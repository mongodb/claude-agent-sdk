# Changelog

## 1.0.0 (2026-12-04)


### ⚠ BREAKING CHANGES

* import from @mongodb/claude-agent-sdk/session-store instead of the package root.

### Features

* **chat:** add mongodb storage mode to demo cli ([c72b49e](https://github.com/mongodb/claude-agent-sdk/commit/c72b49eb20842e4deb2882c9cfbeff43cf52dc7b))
* **session-store:** add python-compatible mongodb store ([b9bd495](https://github.com/mongodb/claude-agent-sdk/commit/b9bd495ecb60d42b9c5885eb3e2cca89d1796411))
* **session-store:** raise EntryTooLargeError for entries over 16 MiB ([56bcc5d](https://github.com/mongodb/claude-agent-sdk/commit/56bcc5dc1d5a09bda7e87bb201a03c982554091d))
* **session-store:** raise EntryTooLargeError for entries over 16 MiB ([14457e5](https://github.com/mongodb/claude-agent-sdk/commit/14457e5e1479e3a6930a33cbebffe44dc37ba32c))


### Bug Fixes

* **deps:** update cross-spawn to 7.1.2 ([b9e2ffc](https://github.com/mongodb/claude-agent-sdk/commit/b9e2ffc997b21df5eaff97f999049c5baba557ce))
* **deps:** update cross-spawn to 7.1.2 (GHSA-ghv9-86vm-4v8m) ([d4b2caf](https://github.com/mongodb/claude-agent-sdk/commit/d4b2caf274015a9f5e862a7e991d9228e51bdf36))
* **session-store:** back off between summary cas retries ([e64f647](https://github.com/mongodb/claude-agent-sdk/commit/e64f6478a208b17262840ee6524ce3d8857d930d))
* **session-store:** distinguish transcript loss from config write failures ([bcaad9a](https://github.com/mongodb/claude-agent-sdk/commit/bcaad9a30ca61cb6ba09c459883165bbee080f29))
* **session-store:** read plain values from the primary ([f78ddfa](https://github.com/mongodb/claude-agent-sdk/commit/f78ddfaa0db543a7aade431d6b91315e69c7f9b1))
* **session-store:** read plain values from the primary ([1ebd303](https://github.com/mongodb/claude-agent-sdk/commit/1ebd303238db6667913e81845e5a0d4d48df159e))
* **session-store:** treat 16 MiB entries as oversized and add troubleshooting guide ([7d7a469](https://github.com/mongodb/claude-agent-sdk/commit/7d7a469565ee97b23945a14f9e5d8a9efeaa54a9))
* **session-store:** treat 16 MiB entries as oversized and add troubleshooting guide, fix error handling ([d2e2893](https://github.com/mongodb/claude-agent-sdk/commit/d2e28932c7cfdbe9c45f1c7e618dd8b1fe387e40))


### Build System

* publish as @mongodb/claude-agent-sdk/session-store ([bcd041b](https://github.com/mongodb/claude-agent-sdk/commit/bcd041b060a86213ddba3417692e1dbecc38acfc))
