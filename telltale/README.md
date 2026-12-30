# Telltale

A lie detector game. It reads pulse and facial changes, learns how one person reacts to
practice truths and practice lies, then compares their real answers with those.

It measures **reactions, not lies**. Nerves, surprise and laughing set it off too. Don't use it
to accuse anyone or to make a decision about them, and only use it with people who agreed.

## Open it online

Go to `/telltale/` on the Orion site. Webcam modes run in the browser, and video isn't sent to the server.
The finger sensor needs Chrome or Edge on a computer.

## Run it on your laptop

1. Download the `telltale` folder.
2. Double-click `Start.pyw`. It needs Python, but no extra packages.
3. Use Chrome or Edge. The app opens at `http://localhost:8765`.

It works offline. Video is processed in the browser and is never recorded or sent anywhere.

## Two ways to read the pulse

| Mode | Hardware | Good for |
| --- | --- | --- |
| Webcam only | None | Trying it now. Heart rate is averaged over 12 seconds, so short spikes are blurred. |
| Webcam and finger sensor | ESP32 or Uno, plus a MAX30102 | Better pulse data: every beat, and how strong each beat is. |

## Wiring the MAX30102

| MAX30102 | ESP32 DevKit | Arduino / Freenove Uno |
| --- | --- | --- |
| VIN | 3V3 | 3.3V |
| GND | GND | GND |
| SDA | GPIO21 | A4 |
| SCL | GPIO22 | A5 |

Leave the other pins empty. Use the ESP32 if you have the choice, because its pins run at 3.3 V.

Upload `pulse_sender/pulse_sender.ino` from the Arduino IDE ("ESP32 Dev Module" or
"Arduino Uno"). There are no libraries to install. Close the Serial Monitor before connecting.

An analogue PulseSensor or AD8232 ECG board also works in principle: set `USE_ANALOG_SENSOR` to 1
and wire the signal to GPIO34 (ESP32) or A0 (Uno). This path compiles but is otherwise untested.
**With ECG electrodes on someone, run the laptop on battery with the charger and every other
mains-powered cable unplugged.** The MAX30102 only shines light on the skin.

## Getting a good reading

- Light the face evenly from the front. Avoid flickering lamps, and a window behind the person.
- Sit about 50 to 70 cm from the camera and keep still.
- Rest the finger lightly. Pressing hard squeezes the pulse out. Tape or a soft clip helps.
- Ask yes or no questions and allow one-word answers.

## Manual graph

**Open manual graph** on the set-up page draws every movement and makes no judgement. You read it.

- The first 15 seconds set the person's normal range, shown as a shaded band. **Set normal** redoes it from the last 15.
- The line turns red outside the band. Percentages are compared with normal (100%).
- **Space** marks a question, **A** marks an answer, **P** pauses. Drag to look back, or point at the graph for values.
- It keeps the last 10 minutes. **Save picture** and **Save data** (CSV, 10 rows a second) export it.

## How it scores

1. **Calm, 40 s.** Finds the usual range of seven measurements: heart rate, pulse strength,
   blinking, eye movement, brows, mouth and head movement.
2. **Practice.** Three truths and three deliberate lies.
3. **Questions.** The 10 s after each question are compared with calm. The result is placed on a
   line from "like the practice truths" (0) to "like the practice lies" (1). Under 0.35 is a truth
   call, over 0.65 is a lie call, and in between is too close to call.

If the practice lies don't stand out, it says so and makes no calls. The channel weights and
cut-offs in `scoring.js` are sensible guesses, not values fitted to real people. Use
"What was it really?" on the results page to measure your own hit rate.

## Problems

| What you see | Try |
| --- | --- |
| Sensor not found | Check all four wires, and solder the header pins. Some cheap boards pull SDA and SCL up to 1.8 V. If yours has a 1V8/3V3 solder pad, bridge 3V3. |
| Could not open that port | Close the Serial Monitor or Plotter. |
| Port not listed | Use a USB data cable and check the CH340 or CP210x driver. |
| Too bright, or weak pulse | Change `LED_CURRENT` in the sketch. |
| Weak webcam pulse | More front light, less movement. |

## Files

- `Start.pyw`: launcher
- `signals.js`: heartbeat detection and webcam pulse
- `scoring.js`: measurements, calibration and calls
- `face.js`, `sensor.js`, `chart.js`, `app.js`: camera, USB, chart, interface
- `manual.js`: manual graph
- `vendor/face_mesh`: Google MediaPipe Face Mesh (Apache 2.0)
- `signals.test.js`: run `npm test` (Node, optional)
