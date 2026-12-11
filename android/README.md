# bordr for Android

An Android app that puts your own bordr on your phone as a real app: its own icon, a home-screen
widget that says which agents need you, and notifications that open the app instead of a browser
tab.

It is a frame around the web app, not a second client. Everything you can do in bordr you do in
the same pages, loaded from your own instance. Nothing is built in: on first run the app asks for
your bordr's address, and that address is the only thing it stores.

You install it by sideloading an APK you build yourself. It is not on Google Play.

| Agents waiting                                                        | All quiet                                         | Unreachable                                                     |
| --------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------- |
| ![Widget listing three agents that need you](docs/attention-tall.png) | ![Widget saying all quiet](docs/quiet-medium.png) | ![Widget saying bordr cannot be reached](docs/offline-tall.png) |

These images are the real widget, drawn by the test suite. See [How it is tested](#how-it-is-tested).

## Build it

You need [Docker](https://docs.docker.com/get-docker/) and [Bun](https://bun.sh). You do not need
a JDK, Android Studio or the Android SDK.

```bash
bun run apk
```

That runs Gradle inside a public Android SDK image pinned by digest, runs the unit tests, and
leaves the app at `android/dist/bordr-android-<version>.apk` with its SHA-256 printed beside it.
The first run downloads the image (about 4 GB) and Gradle's dependencies; later runs reuse them
from `~/.cache/bordr/android`.

| Option                | What it does                                                            |
| --------------------- | ----------------------------------------------------------------------- |
| `--no-tests`          | Build the APK without running the unit tests.                           |
| `--signing-dir <dir>` | Where the signing key lives. Default `~/.config/bordr/android-signing`. |
| `--cache-dir <dir>`   | Where Gradle's downloads are kept. Default `~/.cache/bordr/android`.    |

If you already have Android Studio, open the `android/` folder in it, or run
`./gradlew assembleRelease` there. Without the signing folder that build is signed with the SDK's
debug key, which installs fine but cannot update an APK built by `bun run apk`.

### The signing key

Android only installs an update over an app signed with the same key. So `bun run apk` makes one
key the first time you run it, keeps it in `~/.config/bordr/android-signing` (outside the
repository, readable only by you), and uses it for every later build.

Keep that folder. If you lose it, the next build cannot update the app on your phone: you
uninstall the old one and install the new one, and enter your address again. Nothing else is lost,
because the app holds no data of its own.

An APK built on someone else's machine is signed with their key. Build your own rather than
installing one you were sent.

## Install it

With the phone plugged in and USB debugging on:

```bash
adb install -r android/dist/bordr-android-<version>.apk
```

Or copy the APK to the phone and open it from the Files app. Android asks you to allow that app to
install unknown apps the first time, and Play Protect may ask whether to scan it.

## First run

1. Make sure the phone can reach your bordr. For most people that means the Tailscale app is
   installed and connected.
2. Open bordr and enter the address you use in a browser, for example
   `https://your-machine.your-tailnet.ts.net`.
3. Tap **Check and save**. The app asks that address for its agent list before saving, so a typo
   shows up here and not later as an empty widget.

A bare name is taken as `https://`. A bare IP address, or anything with a port, is taken as
`http://`. Type the scheme to say exactly which you mean.

To change the address later, long-press the app icon and choose **Change bordr address**.

## The widget

Long-press the home screen, choose **Widgets**, and add **bordr**. It is one widget that redraws
itself as you resize it:

| Height       | What it shows                                                             |
| ------------ | ------------------------------------------------------------------------- |
| One row      | The number of agents waiting.                                             |
| Two rows     | The headline and the one or two most urgent agents.                       |
| Three, four… | Three agents, then five, with a breakdown and which machines they are on. |

How many launcher rows each of those takes depends on the phone: the widget lists as many agents as
the height it is given has room for.

An agent needs you when it is blocked on a question, or when it has finished and you have not
opened it since. Questions come first. Tap a row to open that conversation, tap anywhere else to
open the list, and tap the arrow to refresh now.

If bordr cannot be reached the widget says why, keeps the last reading on screen, and marks it
`offline` with the time it was taken.

### How fresh it is

The widget refreshes when you open or leave the app, when you tap its refresh arrow, and about
every 15 minutes in the background. Fifteen minutes is the shortest interval Android gives
background work, and a phone that is saving battery can stretch it.

## The quick-settings tile

Edit the quick-settings panel and add **bordr**. The tile shows how many agents are waiting and is
lit when that is not zero; tapping it opens the list. It reads the same stored reading as the
widget and asks for a fresh one each time the panel opens.

## Notifications

When an agent becomes blocked the app raises a notification with bordr's icon, the agent's name and
its question. Tapping it opens that conversation in the app. One question notifies once; several
waiting agents are grouped under a summary that opens the list.

These notifications come from the same background refresh as the widget, so they can arrive up to
about 15 minutes after the agent stopped. The web app's own push notifications are immediate, but
they need a browser: Android's embedded web view has no push support, so they cannot be delivered
inside this app. If you want both, keep bordr installed from Chrome as well and leave its
notifications on there.

Turn the app's notifications off on the address screen, or in Android's settings for the app.

## What the app can see and do

- It stores your bordr's address, the last agent list it read, and whether notifications are on.
  It stores no password or token, because bordr has none: your tailnet is the boundary, exactly as
  in the [security model](../SECURITY.md).
- It talks only to the address you entered. A link that leads anywhere else opens in your browser.
- It allows plain `http://`, because that is how bordr serves a tailnet when you have not put
  `tailscale serve` in front of it. Tailscale encrypts that traffic between your devices.
- The widget and notifications use two requests the web app already makes: `GET /api/agents` and
  `GET /api/read-state`. The app adds nothing to the server.
- Android backups of the app are switched off.

## How it is tested

`bun run apk` runs the unit tests before it builds:

- The mapping from bordr's agent list to what the widget says, which questions notify, and how an
  address is tidied and kept on its own origin, on a plain JVM.
- The widget itself, drawn to PNG files in nine states and sizes by Robolectric and Roborazzi. The
  images land in `android/app/build/outputs/widget/`; the three at the top of this page are copies.

This version was built and tested without a phone or an emulator. The APK's manifest, signature and
widget rendering are checked; the web view, the address screen and real notifications have not yet
been exercised on a device, and nor has the quick-settings tile. Treat it as a first release and
[say what breaks](https://github.com/AnnasCookies/bordr/issues).

## Where things are

| Path                                       | What it is                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------ |
| `scripts/apk.ts`                           | The `bun run apk` command.                                                           |
| `android/app/src/main/.../data/`           | Reading bordr's answers and turning them into what the widget says. No Android code. |
| `android/app/src/main/.../widget/`         | The widget, written with Jetpack Glance.                                             |
| `android/app/src/main/.../notify/`         | Which questions notify, and the notifications themselves.                            |
| `android/app/src/main/.../tile/`           | The quick-settings tile.                                                             |
| `android/app/src/main/.../sync/`           | The background refresh.                                                              |
| `android/app/src/main/.../MainActivity.kt` | The web view around your instance.                                                   |
| `android/app/src/test/`                    | The tests, including the one that draws the widget.                                  |
