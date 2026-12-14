# gbp homebase for iphone

version 2.3.0, build 1. the beta targets ios 17.4 and later. it bundles the react desk in a swiftui app, with native market requests and a local paper trade journal. it can run without a mac, a wallet or a chatgpt login once installed. the app does not include a transaction signer.

## open the iphone project

if you have the xcode project zip, unzip it and open `GBPHomebase.xcodeproj`. it already includes `Homebase/desk.html`. select the `GBPHomebase` scheme and an iphone simulator, then press run.

if you have the git checkout, run these commands from the repository root using node 24 or newer.

```sh
npm ci
npm run test:ios
open ios/GBPHomebase.xcodeproj
```

the tests bundle the dashboard, check the swift code against the macos sdk, exercise saved receipts and the network rules, and check the project files. when the iphone sdk is available they also compile an unsigned iphone build. a skipped device build still needs to be checked in xcode. rerun `npm run build:ios` after changing the dashboard.

## testflight

1. install the current [xcode](https://apps.apple.com/gb/app/xcode/id497799835), finish first launch with ios support and sign in to your [apple developer program](https://developer.apple.com/programs/) team. use xcode 26 or later with the ios 26 sdk or later.
2. create or select an app record in [app store connect](https://appstoreconnect.apple.com/). use the same registered bundle identifier in xcode. set your team in signing and capabilities, or follow the two assignments in `Signing.xcconfig` to create `Signing.local.xcconfig` alongside it. keep signing credentials out of the repository.
3. run the app on a simulator and a device. verify the checklist below. select a generic ios device and choose product → archive. with the git checkout and local signing config, `BUILD_NUMBER=1 npm run ios:archive` also builds a signed archive. increment the number for subsequent uploads of the same version.
4. in xcode organizer choose distribute app → testflight internal only for a private team beta. this choice restricts the build to internal testers. if external invitations are needed, choose testflight and app store instead and complete apple’s beta review steps.
5. after processing, complete the export compliance questions as applicable. add the build to an internal testing group and select your own account as a tester. open the invitation in [testflight](https://apps.apple.com/gb/app/testflight/id899247664) on your iphone.

[apple distribution guide](https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/)

## what to test

- in public data, check all six currencies, the source times, and the current ethereum block. a missing rate or an empty tgbp route list can be genuine. no demo values should appear.
- switch to demo with airplane mode on. change the amount, inspect a route and simulate a hop. compare the input, final output, gas and estimated net.
- close and reopen the app. check the receipt in history, try sharing it, then clear it. the journal keeps at most 200 entries on this device. the dashboard blotter only covers the open session.
- check a small screen and landscape mode. leave the app open in the background, return and check that expired quotes cannot be used.

## data handling

public quotes use read-only ethereum requests through publicnode or drpc, with eth/gbp from coinbase or kraken. gmo coin, exchangerate-api and frankfurter supply fx rates. these providers receive market requests and can see your network address. blockchain quote requests can include the trade size. the app stores paper receipts locally. sharing a receipt uses the system share sheet. demo prices and profits are simulated.
