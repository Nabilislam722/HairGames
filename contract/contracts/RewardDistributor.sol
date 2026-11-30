// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/**
 * @title HairGamesV2 Reward Distributor
 * @notice Holds one ERC-20 token (HEMI for the weekly event prizes) and pays each wallet what the team
 *         has allocated to it. Deploy one per reward token.
 *
 * How it's used:
 * 1. Fund it: send it tokens with a plain transfer, or approve and call fund() to also log a Funded event.
 * 2. Allocate: allocate() or bulkAllocate() adds an amount to each wallet. Allocations add up, so each
 *    week's prizes go on top of whatever a wallet hasn't claimed yet.
 * 3. Claim: an eligible wallet calls claim() and receives everything allocated to it that it hasn't
 *    claimed. The HairGames Rewards page reads allocated() and claimed() and calls claim().
 *
 * Guarantees for players:
 * - Every allocation must be covered: the contract has to hold enough tokens to pay every unclaimed
 *   allocation, so a wallet shown as eligible can always claim.
 * - withdraw() only takes tokens nobody is owed. Taking back an allocation needs deallocate(), which is
 *   public on chain as a Deallocated event.
 *
 * Safety for the team:
 * - A batch can carry a note, like "Weekly event · week 47". A note can only be used once, so a batch
 *   sent twice by mistake is rejected instead of paying everyone twice. (Batches without a note aren't
 *   checked.)
 * - Roles instead of one owner: the admin (two-step transfer with a delay) manages roles and recovers
 *   other tokens sent here by mistake; allocators allocate, deallocate and can send rewards straight to
 *   wallets; pausers pause claims; treasurers withdraw tokens nobody is owed. A backend can later be
 *   given ALLOCATOR_ROLE alone to pay the weekly winners automatically.
 *
 * Every change emits an event, so a page or indexer can show a wallet's history: Allocated and
 * Deallocated per wallet, with the batch they belong to, and AllocationBatch / DeallocationBatch with
 * the batch's note and totals.
 */
contract HairGamesV2RewardDistributor is AccessControlDefaultAdminRules, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    bytes32 public constant ALLOCATOR_ROLE = keccak256("ALLOCATOR_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    bytes32 public constant TREASURER_ROLE = keccak256("TREASURER_ROLE");

    /// The most wallets in one batch, which keeps a batch well inside a block's gas limit.
    uint256 public constant MAX_BATCH = 500;

    /// The token this contract pays out.
    IERC20 public immutable token;

    /// Everything allocated to a wallet, minus what was deallocated. Includes what it has claimed.
    mapping(address => uint256) public allocated;
    /// Everything a wallet has claimed.
    mapping(address => uint256) public claimed;

    /// Sum of allocated over all wallets.
    uint256 public totalAllocated;
    /// Sum of claimed over all wallets.
    uint256 public totalClaimed;
    /// Number of batches so far; each allocate, bulkAllocate, deallocate or bulkDeallocate is one.
    uint256 public batchCount;

    /// Notes already used, by keccak256 of the note.
    mapping(bytes32 => bool) public noteUsed;

    event Funded(address indexed from, uint256 amount);
    event AllocationBatch(uint256 indexed batchId, address indexed by, string note, uint256 wallets, uint256 total);
    event DeallocationBatch(uint256 indexed batchId, address indexed by, string note, uint256 wallets, uint256 total);
    /// `newAllocation` is the wallet's allocated() after this change.
    event Allocated(address indexed account, uint256 indexed batchId, uint256 amount, uint256 newAllocation);
    event Deallocated(address indexed account, uint256 indexed batchId, uint256 amount, uint256 newAllocation);
    /// `by` is the wallet itself, or an allocator that sent the reward to it.
    event Claimed(address indexed account, uint256 amount, address indexed by);
    event Withdrawn(address indexed to, uint256 amount);
    event TokensRecovered(address indexed otherToken, address indexed to, uint256 amount);

    error ZeroAddress();
    error ZeroAmount();
    error EmptyBatch();
    error BatchTooLarge(uint256 wallets, uint256 max);
    error LengthMismatch();
    error NoteAlreadyUsed(string note);
    error NotEnoughFunding(uint256 owed, uint256 held);
    error MoreThanUnclaimed(address account, uint256 unclaimed);
    error NothingToClaim();
    error MoreThanSurplus(uint256 surplus);
    error CannotRecoverRewardToken();

    /**
     * @param admin       holds every role at first; hand roles out with grantRole
     * @param adminDelay  seconds a new admin must wait before accepting the admin role
     * @param token_      the token to pay out, e.g. HEMI
     */
    constructor(address admin, uint48 adminDelay, IERC20 token_) AccessControlDefaultAdminRules(adminDelay, admin) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
        _grantRole(ALLOCATOR_ROLE, admin);
        _grantRole(PAUSER_ROLE, admin);
        _grantRole(TREASURER_ROLE, admin);
    }

    // ─── Funding ────────────────────────────────────────────────────────

    /// Pulls `amount` tokens from the caller (approve this contract first). A plain transfer funds it too.
    function fund(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit Funded(msg.sender, token.balanceOf(address(this)) - before);
    }

    // ─── Allocating ─────────────────────────────────────────────────────

    /// Adds `amount` to one wallet's allocation.
    function allocate(address account, uint256 amount, string calldata note) external onlyRole(ALLOCATOR_ROLE) {
        uint256 batchId = _newBatch(note);
        _allocate(account, amount, batchId);
        totalAllocated += amount;
        _requireFunded();
        emit AllocationBatch(batchId, msg.sender, note, 1, amount);
    }

    /// Adds `amounts[i]` to `accounts[i]`'s allocation, up to MAX_BATCH wallets. A wallet may appear twice.
    function bulkAllocate(address[] calldata accounts, uint256[] calldata amounts, string calldata note)
        external
        onlyRole(ALLOCATOR_ROLE)
    {
        _checkBatch(accounts.length, amounts.length);
        uint256 batchId = _newBatch(note);
        uint256 total;
        for (uint256 i; i < accounts.length; ++i) {
            _allocate(accounts[i], amounts[i], batchId);
            total += amounts[i];
        }
        totalAllocated += total;
        _requireFunded();
        emit AllocationBatch(batchId, msg.sender, note, accounts.length, total);
    }

    /// Takes back `amount` of one wallet's unclaimed allocation.
    function deallocate(address account, uint256 amount, string calldata note) external onlyRole(ALLOCATOR_ROLE) {
        uint256 batchId = _newBatch(note);
        _deallocate(account, amount, batchId);
        totalAllocated -= amount;
        emit DeallocationBatch(batchId, msg.sender, note, 1, amount);
    }

    /// Takes back `amounts[i]` of `accounts[i]`'s unclaimed allocation, up to MAX_BATCH wallets.
    function bulkDeallocate(address[] calldata accounts, uint256[] calldata amounts, string calldata note)
        external
        onlyRole(ALLOCATOR_ROLE)
    {
        _checkBatch(accounts.length, amounts.length);
        uint256 batchId = _newBatch(note);
        uint256 total;
        for (uint256 i; i < accounts.length; ++i) {
            _deallocate(accounts[i], amounts[i], batchId);
            total += amounts[i];
        }
        totalAllocated -= total;
        emit DeallocationBatch(batchId, msg.sender, note, accounts.length, total);
    }

    // ─── Claiming ───────────────────────────────────────────────────────

    /// Sends the caller everything allocated to it that it hasn't claimed yet.
    function claim() external nonReentrant whenNotPaused returns (uint256 amount) {
        amount = _claim(msg.sender);
        if (amount == 0) revert NothingToClaim();
    }

    /// Sends a wallet its unclaimed reward without waiting for it to claim (an airdrop).
    function claimFor(address account) external onlyRole(ALLOCATOR_ROLE) nonReentrant whenNotPaused returns (uint256 amount) {
        amount = _claim(account);
        if (amount == 0) revert NothingToClaim();
    }

    /// claimFor for up to MAX_BATCH wallets. Wallets with nothing to claim are skipped.
    function claimForMany(address[] calldata accounts)
        external
        onlyRole(ALLOCATOR_ROLE)
        nonReentrant
        whenNotPaused
        returns (uint256 total)
    {
        _checkBatch(accounts.length, accounts.length);
        for (uint256 i; i < accounts.length; ++i) {
            total += _claim(accounts[i]);
        }
    }

    // Admin 

    /// Stops claims. Allocating still works, so prizes can be set up while claims are paused.
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    /// Sends `amount` of the tokens nobody is owed (see surplus()) to `to`.
    function withdraw(address to, uint256 amount) external onlyRole(TREASURER_ROLE) nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 free = surplus();
        if (amount > free) revert MoreThanSurplus(free);
        token.safeTransfer(to, amount);
        emit Withdrawn(to, amount);
    }

    /// Sends back another token sent here by mistake. The reward token can only leave through withdraw().
    function recoverERC20(IERC20 otherToken, address to, uint256 amount) external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant {
        if (address(otherToken) == address(token)) revert CannotRecoverRewardToken();
        if (to == address(0)) revert ZeroAddress();
        otherToken.safeTransfer(to, amount);
        emit TokensRecovered(address(otherToken), to, amount);
    }

    // Views 

    /// What a wallet can claim right now.
    function claimable(address account) public view returns (uint256) {
        return allocated[account] - claimed[account];
    }

    /// A wallet's whole position in one call.
    function allocationOf(address account) external view returns (uint256 allocated_, uint256 claimed_, uint256 claimable_) {
        allocated_ = allocated[account];
        claimed_ = claimed[account];
        claimable_ = allocated_ - claimed_;
    }

    /// claimable() for many wallets, e.g. for an admin page.
    function claimableOf(address[] calldata accounts) external view returns (uint256[] memory amounts) {
        amounts = new uint256[](accounts.length);
        for (uint256 i; i < accounts.length; ++i) {
            amounts[i] = allocated[accounts[i]] - claimed[accounts[i]];
        }
    }

    /// Tokens allocated but not claimed yet: what the contract owes.
    function outstanding() public view returns (uint256) {
        return totalAllocated - totalClaimed;
    }

    /// Tokens held beyond what's owed: what can still be allocated, or withdrawn.
    function surplus() public view returns (uint256) {
        uint256 held = token.balanceOf(address(this));
        uint256 owed = outstanding();
        return held > owed ? held - owed : 0;
    }

    /// Whether a batch note has been used.
    function isNoteUsed(string calldata note) external view returns (bool) {
        return noteUsed[keccak256(bytes(note))];
    }

    // Internals

    function _checkBatch(uint256 wallets, uint256 amounts) private pure {
        if (wallets == 0) revert EmptyBatch();
        if (wallets != amounts) revert LengthMismatch();
        if (wallets > MAX_BATCH) revert BatchTooLarge(wallets, MAX_BATCH);
    }

    function _newBatch(string calldata note) private returns (uint256 batchId) {
        if (bytes(note).length != 0) {
            bytes32 key = keccak256(bytes(note));
            if (noteUsed[key]) revert NoteAlreadyUsed(note);
            noteUsed[key] = true;
        }
        batchId = ++batchCount;
    }

    function _allocate(address account, uint256 amount, uint256 batchId) private {
        if (account == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 next = allocated[account] + amount;
        allocated[account] = next;
        emit Allocated(account, batchId, amount, next);
    }

    function _deallocate(address account, uint256 amount, uint256 batchId) private {
        if (amount == 0) revert ZeroAmount();
        uint256 unclaimed = allocated[account] - claimed[account];
        if (amount > unclaimed) revert MoreThanUnclaimed(account, unclaimed);
        uint256 next = allocated[account] - amount;
        allocated[account] = next;
        emit Deallocated(account, batchId, amount, next);
    }

    /// Pays a wallet what it can claim and returns the amount (0 when there's nothing).
    function _claim(address account) private returns (uint256 amount) {
        amount = allocated[account] - claimed[account];
        if (amount == 0) return 0;
        claimed[account] += amount;
        totalClaimed += amount;
        token.safeTransfer(account, amount);
        emit Claimed(account, amount, msg.sender);
    }

    function _requireFunded() private view {
        uint256 held = token.balanceOf(address(this));
        uint256 owed = outstanding();
        if (owed > held) revert NotEnoughFunding(owed, held);
    }
}
