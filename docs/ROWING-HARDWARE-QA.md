# Monday hardware qualification

**MERACH status — unverified.** Passing software tests proves no particular console or firmware works. Use the built-in lake first so a codec or hosting issue cannot obscure Bluetooth results.

## First seven steps

1. **Power on and wake the console.** Enable Bluetooth on the computer. Close phone apps and other tabs that may already hold the rower connection. Use the physical dial for resistance.
2. **Open a supported browser.** Start with current Chrome on Windows with BLE. For the checkout, run `pnpm dev` and open [Workout on this computer](http://127.0.0.1:5173/apps/workout/) without a fixture query. Use the actual Vite port. No deployment or household login is needed. Open **Rowing → Machine diagnostics**. Check secure context and Web Bluetooth picker. A phone needs its own trusted HTTPS page with the reviewed build. A computer’s loopback address does not point to that computer from a phone.
3. **Connect rowing machine.** Choose only your rower and accept any browser or OS permission prompt. Look for **Machine · Connected**, FTMS 1826 found, Rower Data 2AD1 found and notifications subscribed. A badge saying **Simulation** or **Simulated FTMS** cannot qualify the machine.
4. **Perform a short physical test.** In diagnostics choose **Start capture**. Rest briefly, row several easy strokes, change cadence, then rest again. Keep the page visible. Aim for about 20 seconds and note the number of physical strokes after the initial baseline. Stop capture if still active.
5. **Confirm telemetry.** Verify that received packets increase, the latest measurement is recent, and rejected packets stay at zero. Compare machine strokes and rate to the console. Check distance, pace and resistance only if present. Look under **Show all fields** for other reported data. Note any mismatch, missing measurement or constant nonzero rate at rest.
6. **Test scenery.** Check the lake accelerates, coasts to rest and resumes. Open a local video and verify session counts carry over. Try **Pause → 1× preview → Play preview → Back to interactive**. Check time and count stayed frozen, then choose **Resume** and row again. Try **Fullscreen** and **Hide controls**. If video fails, return to the lake to isolate playback from telemetry.
7. **Export when needed.** Choose **Download diagnostics** before switching to another device or leaving Rowing. Inspect the JSON locally. **Clear sample** removes the in-memory sample. Use **Disconnect**, then **Use simulation** or **Back to Workout**.

## What to check next

- Repeat at an easy, moderate and faster comfortable cadence. Compare count *changes* across the same interval. The first report, reconnect and a long gap establish a baseline. Console total distance can include an earlier session. Raw resistance has no assumed relationship to dial positions.
- Stationary packets should never add strokes. With no count changes the scenery should coast to a stop. If the console keeps sending zero rates, the link can remain fresh indefinitely. If it stops reporting, the app marks fields stale after six seconds. Check whether fresh data returns without a page reload.
- Try **Pause** and **Resume**. The session should skip paused counts. Test **Disconnect → Reconnect**, then **Resume** for a paused session. Check that the first count is a baseline and that later increases count once. If the console sleeps naturally, record the resulting state and how it wakes.
- Check **End session → Copy summary**. Switch scenes and check the summary remains unchanged. After **New session** and again after **Reset**, verify the next console count establishes a baseline at zero session strokes. Only subsequent increases should advance the session. Confirm Workout history is unchanged. Record the specific tested browser, OS, console model and firmware only. Do not infer support across the brand.

| Symptom | Next check |
| --- | --- |
| No API or permission denied | Use a top-level trusted page in Chrome on a BLE-capable platform. Check site permissions, operating system Bluetooth access and [host policy](ROWING-DEPLOYMENT.md). |
| Picker empty | Wake the console, release any connection to a companion app and retry. **Show all devices** in diagnostics also lists devices that omit FTMS in advertising. Select only your rower. The app still requests access only to FTMS. |
| Service or characteristic unavailable | Confirm the model and console variant. A Bluetooth logo alone says nothing about FTMS rowing support. Record whether 1826 or 2AD1 was missing. |
| Subscribed, no packets | Row briefly with the console awake and check the notification count. Disconnect and retry. Confirm in the manufacturer documentation whether telemetry requires pairing or a mode selected on the console. |
| Packets rejected, stale or no movement | Download a brief sample. Check flags, count changes, declared length and parser error. A cadence without a changing count cannot propel the scene. Check legacy field widths or split records against documentation before changing the parser. |
| Local video works in preview only, or only on localhost | Compare the codec, autoplay and playback-rate messages. Inspect all enforced media policies on the exact hosted page. |

## Evidence and privacy

Capture is opt-in, in memory, and bounded by 30 seconds or 120 notifications, whichever comes first. Each entry contains UTC receipt time, relative milliseconds, original byte length, up to 64 bytes in hex, and decoded values or a fixed failure reason. The file also includes the current support and link snapshot, feature flags if read, FTMS identifiers and field status. The snapshot at download time may be newer than the captured packets. Capture stops when the tab is hidden, a link ends, or the session ends. A reconnect starts fresh live metrics. The previous sample can still be exported for the same device. Selecting another device clears it.

No device name, Bluetooth address, identifier, account, file name, credential or raw exception message is included. Raw telemetry can contain heart rate, exercise data and precise times. Review before sharing. A downloaded file remains under your control. A no-packet export still helps identify which discovery stage failed.

If FTMS is absent, obtain the exact model, firmware and vendor-published protocol or supported-app information. With separate owner review, a read-only BLE inspector could inventory service and notifying characteristic UUIDs on that rower alone. Compare those with documented standards. A proprietary format needs independent evidence, a separate read-only adapter and new anonymized fixtures. Do not probe controls, change firmware or infer a packet format from a model name. If there is no supported telemetry, use manual strokes or preview.

## Qualification record

| Item | Observation |
| --- | --- |
| Model / console / firmware | Pending |
| Browser / OS / secure context | Pending |
| 1826 / 2AD1 / notification interval / rejections | Pending |
| Console and app counter deltas / rate | Pending |
| Optional fields and dial comparison | Pending |
| Rest, wake, disconnect and recovery | Pending |
| Lake, video, preview and fullscreen | Pending |
| Result and local sample reference | Pending |
