# Default home tab on Android and iOS

Desktop opens on Wallet and remembers the last rail tab in the web view. Android and iOS still open on Chat. This plan adds a Display choice so each phone can start on Wallet or Chat. It does not change send, receive, or DAO navigation, and it does not change the desktop shell.

The choice is the tab selected on a cold start. It does not reset the tab when the app returns from background while the process is still alive. After the process is killed, the next launch uses the saved choice.

## Where it lives today

Android starts at Chat in `ui-lib/src/main/java/com/nighthawkapps/lib/android/ui/screen/navigation/MainNavigation.kt` (`startDestination = BottomNavItem.Chat.route`). Display is theme and fiat currency in `ui-lib/src/main/java/com/nighthawkapps/lib/android/ui/screen/display/view/DisplaySettings.kt`. The theme value is `StandardPreferenceKeys.APP_THEME_VARIANT`, read by `SettingsViewModel.themeSelection`.

iOS starts at Chat in `modules/Sources/Features/Home/Home.swift` (`selectedTab = Tab.chat`). `stealthTests/HomeTests/HomeTests.swift` expects that default. Display is theme and fiat currency in `modules/Sources/Features/Home/NighthawkSettings/Display/DisplayView.swift` and `Display.swift`. The theme is stored by `UserPreferencesStorage.setTheme` in `modules/Sources/Dependencies/UserPreferencesStorage/UserPreferencesStorage.swift`.

## Setting

Add a two-choice control on the existing Display screen, under the theme control:

- Wallet
- Chat

Default remains Chat, so current installs do not move. New installs stay on Chat until the person picks Wallet.

Store it next to the theme preference. It is a UI choice, not a secret. Do not put it with TURN material, and do not write it into a log.

Use the same string keys on every locale. Leave the name Nighthawk untranslated.

## Android

1. Add a string preference beside `APP_THEME_VARIANT`.
2. Add the two choices to `DisplaySettings`, with the same radio pattern as theme.
3. When `MainNavigation` builds the start destination, read that preference. Wallet maps to the wallet route. Anything else, including a missing value, stays Chat.
4. Cover both values in a navigation test. A missing preference must still start on Chat.

## iOS

1. Add the value on `UserPreferencesStorage` beside `setTheme`.
2. Add the two choices to `DisplayView`.
3. When `Home` builds its initial state, read that value into `selectedTab`. A missing value stays `.chat`.
4. Keep the existing Home test that expects Chat by default. Add a case where the stored choice is Wallet and `selectedTab` is `.wallet`.

## Leave alone

- Desktop resume (`localStorage` and the URL hash) already remembers the last tab. Do not copy that onto the phone as part of this setting.
- Do not reorder the mobile tab bar.
- Do not change a flow that already switches to Wallet, Send, or DAO after the app is open.
