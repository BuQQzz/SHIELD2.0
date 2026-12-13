# Benchmarks and the baseline profile

This module measures how smooth the phone app is and collects its baseline
profile. Tests drive the app's `benchmark` build, which is release code
(shrunk and optimised) signed with the debug key. That build installs as
`dev.shield.android.bench`, beside the real app, so the real app and its
pairing are never touched.

| Test                         | What it measures                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `StartupBenchmark`           | Cold start to the first frame, 10 runs                                             |
| `FrameBenchmark.scroll`      | Flinging a 40-exchange chat up and back down                                       |
| `FrameBenchmark.stream`      | A reply streaming in: two tool steps, then markdown with code, a table and a chart |
| `FrameBenchmark.transitions` | Opening and closing the drawer, opening a chat (page turn), starting a new chat    |
| `BaselineProfileGenerator`   | Not a benchmark: collects the profile in `app/src/main/baseline-prof.txt`          |

Each benchmark runs twice: with the baseline profile, as users get it, and
with no compilation, the worst case on a fresh install.

## The stand-in desktop

The tests need a desktop to talk to, but not a model. `bench-desktop.mts` runs
the real phone gateway with scripted chats and replies, so every run sees the
same content. Start it from the repository root:

```
node_modules/.bin/tsx android/benchmark/bench-desktop.mts
```

The tests pair the bench app on their own. They ask the stand-in's control
port (8799) for a pairing link, which they reach at:

- **Emulator:** 10.0.2.2. Nothing to set up.
- **Phone on USB:** 127.0.0.1, after forwarding both ports:
  ```
  adb reverse tcp:8798 tcp:8798
  adb reverse tcp:8799 tcp:8799
  ```

## Running

Measure on a real phone, because emulator timings mean nothing. Keep the
phone unlocked and awake (`adb shell svc power stayon usb`), then run:

```
cd android
./gradlew :benchmark:connectedBenchmarkAndroidTest -Pandroid.testInstrumentationRunnerArguments.notClass=dev.shield.android.benchmark.BaselineProfileGenerator
```

If every test fails with `Failed to compile`, the phone's dex2oat is broken
(the OnePlus 8T's ROM is like this, and its apps installed from an APK are never
compiled). Add `-Pandroid.testInstrumentationRunnerArguments.skipCompilation=true`
to measure the app as that phone runs it, without the baseline profile.

Results are in `benchmark/build/outputs/connected_android_test_additional_output/`.
Each test has a JSON file and Perfetto traces you can open at ui.perfetto.dev.

`FrameTimingMetric` reports two figures:

- `frameDurationCpuMs`: the time the app takes to produce a frame.
- `frameOverrunMs`: how far past its deadline a frame finished. Negative means
  it was on time. At 120 Hz a frame has 8.3 ms. A positive P90 or P99 means
  dropped frames.

## Updating the baseline profile

Collect the profile again after large UI changes. The emulator works for this:

```
./gradlew :benchmark:connectedBenchmarkAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=dev.shield.android.benchmark.BaselineProfileGenerator
```

Then copy `BaselineProfileGenerator_generate-baseline-prof.txt` from the
output folder over `app/src/main/baseline-prof.txt`.

The benchmark build keeps class names (`app/benchmark-rules.pro`), so the
profile matches the source. R8 maps it onto release builds, and
`profileinstaller` applies it to APKs installed from GitHub as well as from
Play.
