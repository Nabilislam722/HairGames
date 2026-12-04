// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title MadScientist
 * @notice On-chain runs for Mad Scientist: Lab Rampage on HairGames.
 *
 * Every run starts on chain with startRun, which opens a numbered run. When the run ends, the game
 * reports its result to the backend, which checks that the result is possible under the game's rules
 * (kills and score against the waves reached, waves against the time played) and signs it, bound to
 * the run. submitRun checks the signature and closes the run. A quit run is never submitted, so the
 * next startRun simply opens a new one.
 */
contract MadScientist is Ownable2Step, Pausable, ReentrancyGuard {
    using ECDSA for bytes32;

    // State
    address public trustedSigner;
    uint256 public submissionFee;

    /// The run a result can be saved against. A new start replaces it.
    struct Run {
        uint64 runId; // counts up per player; signatures are bound to it
        uint64 startedAt;
        bool active;
    }

    /// A finished run, as the backend checked and signed it. The small types bound each field.
    struct RunResult {
        uint32 score;
        uint32 kills;
        uint16 wave; // waves reached in all, from 1
        uint32 durationMs; // time played, pauses not counted
        uint32 raidId; // the Bitcoin Block Raid played, 0 for a normal run
    }

    struct PlayerStats {
        uint32 runs;
        uint32 bestScore;
        uint16 bestWave;
        uint64 totalScore;
        uint64 totalKills;
    }

    mapping(address => Run) public activeRuns;
    mapping(address => uint64) public runCount;
    mapping(address => PlayerStats) public stats;

    // Events
    event RunStarted(address indexed player, uint256 runId);
    event RunCompleted(
        address indexed player,
        uint256 indexed runId,
        uint256 score,
        uint256 kills,
        uint256 wave,
        uint256 durationMs,
        uint256 raidId,
        bytes32 sessionId
    );
    event TrustedSignerUpdated(address indexed oldSigner, address indexed newSigner);
    event SubmissionFeeUpdated(uint256 oldFee, uint256 newFee);
    event FeesWithdrawn(address indexed to, uint256 amount);

    constructor(address _trustedSigner, uint256 _submissionFee) Ownable(msg.sender) {
        require(_trustedSigner != address(0), "MadScientist: zero signer");
        trustedSigner = _trustedSigner;
        submissionFee = _submissionFee;
    }

    // Gameplay
    /// Opens a run, replacing any run still open.
    function startRun() external whenNotPaused {
        uint64 runId = runCount[msg.sender] + 1;
        runCount[msg.sender] = runId;
        activeRuns[msg.sender] = Run({runId: runId, startedAt: uint64(block.timestamp), active: true});
        emit RunStarted(msg.sender, runId);
    }

    /**
     * Saves a finished run against the caller's open run and closes the run.
     * @param result     The run's result, as the backend checked it.
     * @param sessionId  The backend session the result belongs to.
     * @param signature  Backend signature over keccak256(abi.encode(player, runId, result, sessionId,
     *                   address(this), block.chainid)), EIP-191 prefixed, where runId is the open run's.
     */
    function submitRun(RunResult calldata result, bytes32 sessionId, bytes calldata signature)
        external
        payable
        whenNotPaused
        nonReentrant
    {
        require(msg.value == submissionFee, "MadScientist: incorrect fee");

        Run storage run = activeRuns[msg.sender];
        require(run.active, "MadScientist: no open run");
        // The game counts only time played, so a real run never ends sooner than its own length after
        // the run was opened on chain.
        require(block.timestamp >= uint256(run.startedAt) + result.durationMs / 1000, "MadScientist: finished too fast");

        uint256 runId = run.runId;
        bytes32 digest = keccak256(abi.encode(msg.sender, runId, result, sessionId, address(this), block.chainid));
        require(MessageHashUtils.toEthSignedMessageHash(digest).recover(signature) == trustedSigner, "MadScientist: invalid signature");
        run.active = false;

        PlayerStats storage s = stats[msg.sender];
        s.runs += 1;
        if (result.score > s.bestScore) s.bestScore = result.score;
        if (result.wave > s.bestWave) s.bestWave = result.wave;
        s.totalScore += result.score;
        s.totalKills += result.kills;

        emit RunCompleted(msg.sender, runId, result.score, result.kills, result.wave, result.durationMs, result.raidId, sessionId);
    }

    // Treasury & admin
    function claimFees(address payable _to) external onlyOwner nonReentrant {
        require(_to != address(0), "MadScientist: zero address");
        uint256 balance = address(this).balance;
        require(balance > 0, "MadScientist: nothing to claim");
        (bool success, ) = _to.call{value: balance}("");
        require(success, "MadScientist: transfer failed");
        emit FeesWithdrawn(_to, balance);
    }

    function setTrustedSigner(address _newSigner) external onlyOwner {
        require(_newSigner != address(0), "MadScientist: zero signer");
        emit TrustedSignerUpdated(trustedSigner, _newSigner);
        trustedSigner = _newSigner;
    }

    function setSubmissionFee(uint256 _newFee) external onlyOwner {
        emit SubmissionFeeUpdated(submissionFee, _newFee);
        submissionFee = _newFee;
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }
}
