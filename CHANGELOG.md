# Changelog

Notes for releases before 3.4.1 are on the [releases page](https://github.com/nighthawk-apps/nighthawk-desktop/releases).

## 3.4.1 (unreleased)

- **Linux, mining:** starting to mine in one Nighthawk app no longer stops the miner of another one that is running. This affected 3.3.6 and 3.4.0.
- **Linux, wallet key:** when the key cannot be read back after it is moved to the system keychain, the copy in kernel memory is kept, as it may be the only good one left.
- **Linux and macOS, mining:** a second quit signal ends the miner before the app closes.
- **Chat:** a reconnect no longer starts another one while Nym or Tor is still opening.
