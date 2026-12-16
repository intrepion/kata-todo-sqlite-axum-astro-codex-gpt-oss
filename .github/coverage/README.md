# Authored coverage report

This diagnostic uses a pinned Rust nightly with its LLVM tools and Istanbul source counters before the browser JS transforms. It covers the real SQLite/Axum router and an actual localhost Chrome session through the existing Astro/Vite proxy. A separate production build verifies the real static Astro entry template; it is audited as a template rather than assigned JavaScript counters. Type-only model and client files are called out explicitly. No generated code, dependencies, or test code is included. Counts are added across stacks rather than averaging percentages.

The tests use temporary SQLite files. A loopback port-occupancy check ensures real binary startup returns a diagnostic on the fixed port. The browser uses isolated runner Chrome and a fresh profile. Run the shell harness from the repository root in hosted Linux CI; both 3000 and 4321 must be free. A report failure or low percentage does not gate the build or deploy.

For local runs, set `COVERAGE_WEB_PORT` to a free loopback port if 4321 is
occupied. The API still uses 3000. Local Chromium runs with its normal sandbox;
the existing hosted GitHub workflow keeps its isolated-runner launch options.

The report exercises the actual server binary through HTTP as well as the
occupied-port exit. It preserves two measurable gaps: the normal return after
the server stops listening has no shutdown hook, and Solid suppresses clicks
on disabled delete buttons while a request is pending. The browser verifies
the disabled button rather than bypassing the framework.
