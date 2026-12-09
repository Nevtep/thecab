# Data, secrets and network

- Never read `.env.local`. Project scripts may load it; never print values.
- The root checkout is the user's running copy: do not modify it.
- Database reads for diagnosis use a read-only transaction. Writes, purges and migrations are run by the user or need explicit authorization.
- Public services receive only contract addresses, transaction hashes and block numbers. Never a wallet address. Do not work around rate limits or blocks.
- Hosting logs and other remote access need explicit authorization each time.
- Delete temporary scripts and scratch data after use.
- Force push only with `--force-with-lease`, and only on the phase branch.
