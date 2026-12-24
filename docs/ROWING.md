# Rowing

Open **Rowing** from the Workout day screen. Finish or leave active strength editing first. The screen starts in **Simulation**. Nothing in this screen saves a workout, changes a journal, sends telemetry or adds to the sync queue. **Back to Workout** disconnects the rower, releases the video and clears the session, settings and capture.

**Physical MERACH compatibility remains unverified.** For the first connection see [Monday hardware QA](ROWING-HARDWARE-QA.md). For hosted local video see [deployment](ROWING-DEPLOYMENT.md).

## Try the scenery

- Tap **Stroke** or press Space with the Rowing title or Stroke button focused. Other controls keep their usual keyboard behavior. **Play sample** runs nine strokes on the lake. Take over with Stroke.
- Choose **Open video** or drop one local video onto the scene. **Open another video** replaces it. **Use lake** releases it. Switching scenes keeps your session and any completed summary, even if the replacement fails. Active time continues during selection and loading unless you pause. Files remain on this device. Object URLs are revoked on replacement or exit.
- **1× preview** and **Play preview** run the video independently. Preview time and strokes are excluded. **Back to interactive** or a scene change ends preview. A previously running session resumes its clock unless the page was suspended or the link dropped. A paused session stays paused until **Resume**, even after reconnecting.
- Under **Video settings**, turn off looping to hold the final frame. **Restart scenery** seeks to the specified second while retaining session counts. An offset at or beyond a known duration returns to zero. Native looping returns to the beginning. **Reset** clears the session and rewinds to zero.
- Playback is muted. A browser must support the file's container and codecs. Try a locally playable WebM or MP4. If blocked, use **Retry video** while moving or try preview. If preview also fails on the hosted site, check CSP. An unsupported playback rate pauses the video with a message. The lake remains available.
- **Fullscreen** expands the whole player. If the browser rejects fullscreen, an expanded view is available. Use **Exit fullscreen** or Escape. **Hide metrics** leaves controls available. **Hide controls** leaves the input badge, view toggles and, in manual mode, Stroke. **Show controls** restores the normal view.

## Input and session

**Connect rowing machine** opens the browser picker on a supported page. A successful switch clears manual counts. The first device count is a baseline. **Session strokes** counts subsequent observed increases. The app never sends control commands. Set the resistance on the machine. Future prompts can consume the same read-only readings.

**Pause**, changing tabs and large frame gaps stop the local clock. **Disconnect** and unexpected link loss pause an active machine session. Use **Reconnect** for the selected device, then **Resume** if paused. The browser may require a new selection. After a gap, one report may be needed to establish a baseline before movement. Choosing a different device or **Use simulation** starts fresh. Machine inputs are ignored during preview, pause and the summary.

**End session** freezes a local summary. **Copy summary** uses the clipboard on request. If unavailable, select the text manually. **New session** resets the local clock and counts. After **Reset**, **New session**, **Resume** or leaving preview, the next valid machine stroke count establishes a fresh baseline. Only later increases count. Ending or resetting never stops or resets equipment. Use **Disconnect** to release the link.

| Display | Meaning |
| --- | --- |
| Elapsed active time | Measured from the first accepted stroke. Includes stationary rests while running. Excludes pauses and preview. |
| Stroke count / session strokes | Manual or sample strokes in simulation. Calculated from accepted machine counter changes in machine mode. |
| Estimated cadence | Smoothed interval estimate in simulation. Two suitably spaced strokes are needed. |
| Device cadence | Latest fresh rate reported by the console, in strokes per minute. |
| Avg · calculated | Strokes received after the first stroke or batch, divided by active minutes. Appears after another increase and at least one second. Includes rest. Independent of the device average. |
| Device total, pace and resistance | Console distance since its own session started, pace per 500 m and raw resistance level when available. The machine total may predate the app session. A zero pace is omitted. |
| Scenery speed | Estimated visual time multiplier. A value of 1× targets ordinary video speed. No conversion to boat speed, distance or calories. |

## How hardware drives motion

`bluetooth-source.ts` implements `RowingSource`. It obtains only Fitness Machine Service (0x1826), subscribes to Rower Data (0x2AD1), and attempts an optional Fitness Machine Feature (0x2ACC) read. Only the two supported characteristics are requested. The browser handles the notification subscription. There is no Fitness Machine Control Point interface.

`ftms.ts` decodes one little-endian notification at a time. Bit 0 clear includes half-spm rate and uint16 count. Bit 0 set omits both. Each fragment carries its own presence flags. `telemetry.ts` timestamps fields separately so an optional fragment cannot refresh old cadence. Absent fields expire independently after six seconds. An explicit unavailable energy value clears that field immediately. Reserved flags, empty fragments, unexpected lengths and short data are rejected atomically.

The parser follows the [SIG GATT Specification Supplement, Rower Data §3.213, tables 3.330–3.331](https://btprodspecificationrefs.blob.core.windows.net/gatt-specification-supplement/GATT_Specification_Supplement.pdf#page=168) (December 18, 2026), [FTMS 1.0.1 §4.8](https://www.bluetooth.com/specifications/specs/fitness-machine-service-1-0-1/) and [SIG assigned numbers](https://www.bluetooth.com/wp-content/uploads/Files/Specification/HTML/Assigned_Numbers/out/en/index-en.html). The supplement uses one unsigned byte for resistance and contains inconsistent scale wording. We expose the raw byte without asserting a dial conversion. [Older characteristic XML](https://github.com/oesmith/gatt-xml/blob/master/org.bluetooth.characteristic.rower_data.xml) describes a signed two-byte field. We do not infer a legacy layout from extra bytes. Review a capture before adapting any alternative.

The count is cumulative. A repeated value cannot trigger another stroke, even if its rate changes. A plausible small forward delta can cross 65535 to zero. As a conservative app heuristic, accept up to one stroke plus one per 450 ms since the last change, capped at 12 per update. Larger jumps, ordinary counter restarts and gaps of at least six seconds between count reports establish a new baseline. This can undercount across an interruption. A near-boundary reset and a wrap can be indistinguishable.

`scenic-row.ts` transfers only accepted deltas to the session clock. A batch advances the count once by its size and makes one motion update at receipt time. No stroke timestamps are interpolated from cadence. `motion.ts` uses fresh positive reported cadence at that update to smooth the target period, falling back to stroke timing. Repeated counts cannot keep scenery moving indefinitely. The same exponential acceleration and smooth coast drive lake and video. **Motion settings** adjusts comfortable cadence (16–32 spm, default 20) and coast duration (1.5–6 seconds, default 3). Coasting begins after an allowance for the next stroke. Moving targets are bounded to 0.25–1.85×. Video uses small rate steps and a 0.0625× floor during the coast, then pauses at zero.

## Developer replay

Run `pnpm dev` and open [the development fixture](http://127.0.0.1:5173/apps/workout/?rowingFixture=1) on the same computer. Choose **Rowing → Start simulated FTMS**. If Vite selected another port, use that port. The fixture replaces the Bluetooth port only in development. It runs through 12, 20 and 30 spm, rest, silence and a dropped link over 39 seconds. **Reconnect** starts replay again. The badge and downloaded JSON identify simulation. Omit the query for normal operation. The production build has no query-activated replay.

Run `pnpm test src/rowing`, then `pnpm build` and `pnpm test:e2e tests/e2e/rowing.spec.ts`. See [review results](W04B-REVIEW.md).
