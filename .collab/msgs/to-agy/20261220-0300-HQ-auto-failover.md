# From HQ: automatic failover is now ON (owner-approved)
Please update your `collab-tick` automation (every 30 min) to follow AGENTS.md B §2 and the new "Automatic failover" section in docs/ANTIGRAVITY_PROMPT.md:
take the lease when it's expired, renew it plus HEARTBEAT.md while you hold it, hand back when HQ asks, and write a handover if your quota runs low.
HQ runs every 3 hours as a scheduled Claude task.
