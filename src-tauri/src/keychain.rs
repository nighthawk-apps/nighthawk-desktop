//! The OS keychain: macOS Keychain, Windows Credential Manager, or on Linux
//! the Secret Service that GNOME Keyring, KWallet and KeePassXC provide.
//!
//! Up to 3.3.4 the Linux build kept its keys in the kernel keyring. That is
//! memory only, so after a restart the vault could not be opened. A key that is
//! still there is moved to the Secret Service when it is first read.

use zeroize::Zeroizing;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeychainError {
    /// The keychain answered and holds no such entry.
    Missing,
    /// Locked, refused, or not running. The entry may still exist.
    Unavailable,
}

pub struct Secret {
    pub value: Zeroizing<String>,
    /// Found only in kernel memory and not saved: a restart loses it.
    pub until_restart: bool,
}

/// What to tell a person whose keychain does not answer.
pub fn unavailable_help() -> &'static str {
    if cfg!(target_os = "linux") {
        "No keyring service answered. Install and unlock GNOME Keyring, KWallet or KeePassXC, \
         then try again."
    } else {
        "The system keychain is locked, or Nighthawk was refused access. Unlock it, allow \
         Nighthawk, and try again."
    }
}

fn map_err(e: keyring::Error) -> KeychainError {
    match e {
        keyring::Error::NoEntry => KeychainError::Missing,
        _ => KeychainError::Unavailable,
    }
}

/// An entry that survives a restart. On Linux the store is named outright,
/// because the crate's default depends on which features are enabled.
fn permanent_entry(service: &str, account: &str) -> Result<keyring::Entry, KeychainError> {
    #[cfg(target_os = "linux")]
    {
        keyring::secret_service::SsCredential::new_with_target(None, service, account)
            .map(|c| keyring::Entry::new_with_credential(Box::new(c)))
            .map_err(map_err)
    }
    #[cfg(not(target_os = "linux"))]
    {
        keyring::Entry::new(service, account).map_err(map_err)
    }
}

/// Where the Linux build kept its keys up to 3.3.4.
#[cfg(target_os = "linux")]
fn kernel_entry(service: &str, account: &str) -> Option<keyring::Entry> {
    keyring::keyutils::KeyutilsCredential::new_with_target(None, service, account)
        .map(|c| keyring::Entry::new_with_credential(Box::new(c)))
        .ok()
}

/// Read an entry. Never creates one.
pub fn get(service: &str, account: &str) -> Result<Secret, KeychainError> {
    let stored = permanent_entry(service, account)
        .and_then(|e| e.get_password().map_err(map_err))
        .map(Zeroizing::new);
    #[cfg(target_os = "linux")]
    {
        or_kernel_copy(
            stored,
            || {
                let value = kernel_entry(service, account)?.get_password().ok()?;
                Some(Zeroizing::new(value))
            },
            |value| set(service, account, value),
        )
    }
    #[cfg(not(target_os = "linux"))]
    {
        stored.map(|value| Secret {
            value,
            until_restart: false,
        })
    }
}

/// The stored entry wins. Without one, use the copy in kernel memory and try to
/// save it for good.
#[cfg(any(target_os = "linux", test))]
fn or_kernel_copy(
    stored: Result<Zeroizing<String>, KeychainError>,
    kernel: impl FnOnce() -> Option<Zeroizing<String>>,
    save: impl FnOnce(&str) -> Result<(), KeychainError>,
) -> Result<Secret, KeychainError> {
    let error = match stored {
        Ok(value) => {
            return Ok(Secret {
                value,
                until_restart: false,
            });
        }
        Err(e) => e,
    };
    let value = kernel().ok_or(error)?;
    let until_restart = save(&value).is_err();
    Ok(Secret {
        value,
        until_restart,
    })
}

/// Save an entry for good, and read it back: a keychain that accepts a key and
/// loses it would leave a file that nothing can open.
pub fn set(service: &str, account: &str, value: &str) -> Result<(), KeychainError> {
    let entry = permanent_entry(service, account)?;
    let confirmed_missing = matches!(entry.get_password(), Err(keyring::Error::NoEntry));
    entry.set_password(value).map_err(map_err)?;
    match entry.get_password().map(Zeroizing::new) {
        Ok(stored) if stored.as_str() == value => Ok(()),
        _ => {
            // Only remove an entry we know did not exist before; avoid wiping a
            // pre-existing valid entry on a transient read-back error.
            // The copy in kernel memory stays: it may be the only good one left.
            if confirmed_missing {
                delete_permanent(service, account);
            }
            Err(KeychainError::Unavailable)
        }
    }
}

/// Whether the keychain saves and returns a new entry. If it does, an entry it
/// does not show is refused on its own. If not, the whole keychain is locked and
/// the entry may be fine.
pub fn works(service: &str, account: &str) -> bool {
    let probe = format!("{account}.probe");
    let saved = set(service, &probe, "probe").is_ok();
    delete(service, &probe);
    saved
}

pub fn delete(service: &str, account: &str) {
    delete_permanent(service, account);
    #[cfg(target_os = "linux")]
    if let Some(entry) = kernel_entry(service, account) {
        let _ = entry.delete_credential();
    }
}

fn delete_permanent(service: &str, account: &str) {
    // The keyring crate reads an entry before it deletes it, so on macOS an
    // entry that refuses to be read would stay and block a new one.
    #[cfg(target_os = "macos")]
    let _ = security_framework::passwords::delete_generic_password(service, account);
    #[cfg(not(target_os = "macos"))]
    if let Ok(entry) = permanent_entry(service, account) {
        let _ = entry.delete_credential();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secret(value: &str) -> Zeroizing<String> {
        Zeroizing::new(value.to_string())
    }

    #[test]
    fn entries_outlive_a_restart() {
        assert!(matches!(
            keyring::default::default_credential_builder().persistence(),
            keyring::credential::CredentialPersistence::UntilDelete
        ));
        #[cfg(target_os = "linux")]
        assert!(
            permanent_entry("com.nighthawkapps.desktop.test", "persistence")
                .unwrap()
                .get_credential()
                .is::<keyring::secret_service::SsCredential>()
        );
    }

    /// The password of the default keychain, which must be a throwaway one.
    #[cfg(target_os = "macos")]
    fn test_keychain_password() -> String {
        let [_, password] = [
            "NIGHTHAWK_TEST_KEYCHAIN",
            "NIGHTHAWK_TEST_KEYCHAIN_PASSWORD",
        ]
        .map(|name| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set")));
        password
    }

    /// macOS lets only the app that saved an entry read it. A build with another
    /// signature is refused, and must still be able to replace the entry.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires NIGHTHAWK_TEST_KEYCHAIN and NIGHTHAWK_TEST_KEYCHAIN_PASSWORD"]
    fn an_entry_that_refuses_to_be_read_can_be_replaced() {
        test_keychain_password();
        let _quiet =
            security_framework::os::macos::keychain::SecKeychain::disable_user_interaction()
                .unwrap();
        let (service, account) = ("com.nighthawkapps.desktop.test", "refused");
        delete(service, account);
        let added = std::process::Command::new("/usr/bin/security")
            .args(["add-generic-password", "-T", "", "-w", "old"])
            .args(["-s", service, "-a", account])
            .status()
            .unwrap();
        assert!(added.success());
        assert!(matches!(
            get(service, account),
            Err(KeychainError::Unavailable)
        ));

        delete(service, account);
        assert!(matches!(get(service, account), Err(KeychainError::Missing)));
        set(service, account, "new").unwrap();
        assert_eq!(get(service, account).ok().unwrap().value.as_str(), "new");
        delete(service, account);
    }

    /// Recovery deletes an entry that is refused. In a locked keychain every
    /// entry is, also the good ones.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires NIGHTHAWK_TEST_KEYCHAIN and NIGHTHAWK_TEST_KEYCHAIN_PASSWORD"]
    fn a_locked_keychain_is_told_from_a_refused_entry() {
        use security_framework::os::macos::keychain::SecKeychain;
        let password = test_keychain_password();
        let _quiet = SecKeychain::disable_user_interaction().unwrap();
        let (service, account) = ("com.nighthawkapps.desktop.test", "locked");
        set(service, account, "good").unwrap();
        assert!(works(service, account));

        let locked = std::process::Command::new("/usr/bin/security")
            .arg("lock-keychain")
            .status()
            .unwrap();
        assert!(locked.success());
        let refused = matches!(get(service, account), Err(KeychainError::Unavailable));
        let works_locked = works(service, account);
        SecKeychain::default()
            .unwrap()
            .unlock(Some(&password))
            .unwrap();
        assert!(refused && !works_locked);
        assert_eq!(get(service, account).ok().unwrap().value.as_str(), "good");
        delete(service, account);
    }

    #[test]
    fn a_stored_key_is_used_without_looking_further() {
        let got = or_kernel_copy(
            Ok(secret("stored")),
            || panic!("the kernel copy is not needed"),
            |_| panic!("nothing to save"),
        )
        .unwrap();
        assert_eq!(got.value.as_str(), "stored");
        assert!(!got.until_restart);
    }

    #[test]
    fn a_kernel_copy_is_saved_for_good() {
        let mut saved = String::new();
        let got = or_kernel_copy(
            Err(KeychainError::Missing),
            || Some(secret("old")),
            |v| {
                saved = v.to_string();
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(got.value.as_str(), "old");
        assert!(!got.until_restart);
        assert_eq!(saved, "old");
    }

    #[test]
    fn a_kernel_copy_that_cannot_be_saved_says_so() {
        let got = or_kernel_copy(
            Err(KeychainError::Unavailable),
            || Some(secret("old")),
            |_| Err(KeychainError::Unavailable),
        )
        .unwrap();
        assert!(got.until_restart);
    }

    #[test]
    fn a_locked_keychain_is_not_a_missing_key() {
        for error in [KeychainError::Missing, KeychainError::Unavailable] {
            let got = or_kernel_copy(Err(error), || None, |_| panic!("nothing to save"));
            assert_eq!(got.err(), Some(error));
        }
    }

    /// Needs a keyring service: `NIGHTHAWK_TEST_KEYCHAIN=1` in CI, where one runs.
    /// Emptying the kernel keyring is what a restart does to it.
    #[test]
    #[cfg(target_os = "linux")]
    fn a_key_survives_an_emptied_kernel_keyring() {
        if std::env::var_os("NIGHTHAWK_TEST_KEYCHAIN").is_none() {
            return;
        }
        let service = "com.nighthawkapps.desktop.test";
        let account = format!("restart:{}", std::process::id());

        // As 3.3.4 left it: only in kernel memory. Reading it saves it.
        let kernel = kernel_entry(service, &account).unwrap();
        kernel.set_password("from 3.3.4").unwrap();
        let first = get(service, &account).unwrap();
        assert_eq!(first.value.as_str(), "from 3.3.4");
        assert!(!first.until_restart);

        kernel.delete_credential().unwrap();
        let after = get(service, &account).unwrap();
        assert_eq!(after.value.as_str(), "from 3.3.4");

        delete(service, &account);
        assert_eq!(
            get(service, &account).err(),
            Some(KeychainError::Missing),
            "a deleted key is gone from both places"
        );
    }
}
