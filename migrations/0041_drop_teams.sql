UPDATE swarms SET steering = 'open', team = NULL WHERE steering = 'team' OR team IS NOT NULL;
DROP TABLE IF EXISTS team_members;
DROP TABLE IF EXISTS teams;
