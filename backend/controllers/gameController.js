import { GAME_CONFIG } from "../config/constants.js";

// Need for Hair's points countdown, shown while racing. Every game saves on the hub now (hubController.js),
// with its result checked by services/reportedGames.js; the old per-game signing endpoints are gone.
export const getRaceConfig = (req, res) => {
  res.json({
    initialPoints: GAME_CONFIG.RACE_INITIAL_POINTS,
    decrementPerSecond: GAME_CONFIG.RACE_POINTS_DECREMENT_PER_SECOND,
  });
};
