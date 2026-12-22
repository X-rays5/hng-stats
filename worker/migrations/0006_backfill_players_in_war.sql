-- QueryServerInfo playersInWar is always 0; use the summed faction war-channel counts instead.
UPDATE samples
SET players_in_war = us_online + de_online + su_online
WHERE (players_in_war IS NULL OR players_in_war = 0)
  AND us_online IS NOT NULL
  AND de_online IS NOT NULL
  AND su_online IS NOT NULL;
