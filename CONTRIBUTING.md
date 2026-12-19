# Contributing

Start with a focused issue or an example showing the interval, expected block heights and observed result. Remove provider URLs containing keys and any private user data. For API or schema changes, describe the compatibility and migration plan before implementation.

Develop on a branch from main. Use Node.js 22+, run `npm ci` and `npm run check`. Add a deterministic regression for any change in boundary selection or verification. Use the loopback chain for integration tests. Keep public RPC calls opt-in and label mock data.

Include the motivation, verification commands, limitations and any documentation changes in the pull request. Keep individual authorship accurate. Contributors are responsible for reviewing and testing AI-assisted changes. Contributions use the project MIT license.
