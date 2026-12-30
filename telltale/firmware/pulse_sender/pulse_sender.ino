/*
  Telltale pulse sender: ESP32 DevKit or Arduino Uno. No extra libraries needed.

  Sends 100 pulse samples a second over USB at 115200 baud:
    H,1,max30102      which sensor is active (repeated every 2 s)
    D,<ms>,<value>    one sample
    E,no-sensor       MAX30102 not answering (retried every second)

  MAX30102 wiring     ESP32: VIN->3V3  GND->GND  SDA->GPIO21  SCL->GPIO22
                      Uno:   VIN->3.3V GND->GND  SDA->A4      SCL->A5
*/
#include <Wire.h>

// Set to 1 for an analogue sensor (PulseSensor or AD8232 ECG) instead.
// Signal wire: ESP32 GPIO34, Uno A0. Power it from 3.3 V.
#define USE_ANALOG_SENSOR 0

// LED drive, 0.2 mA per step. Raise if the app says the signal is weak,
// lower if it says the sensor is saturated.
const uint8_t LED_CURRENT = 0x24;

const uint32_t SAMPLE_US = 10000;  // 100 Hz
const uint8_t MAX_ADDR = 0x57;

#if defined(ESP32)
const int ANALOG_PIN = 34;
#else
const int ANALOG_PIN = A0;
#endif

bool ready = false;
uint32_t lastHello = 0, lastTry = 0, lastSample = 0;

bool writeReg(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(MAX_ADDR);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

// Reads n bytes starting at reg. False if the sensor did not answer in full.
bool readRegs(uint8_t reg, uint8_t *out, uint8_t n) {
  Wire.beginTransmission(MAX_ADDR);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(MAX_ADDR, n) != n) return false;
  for (uint8_t i = 0; i < n; i++) out[i] = Wire.read();
  return true;
}

bool startMax30102() {
  uint8_t id = 0;
  if (!readRegs(0xFF, &id, 1) || id != 0x15) return false;
  writeReg(0x09, 0x40);  // reset
  delay(50);
  bool ok = writeReg(0x08, 0x50);           // average 4 readings, FIFO rolls over
  ok &= writeReg(0x0A, 0x2F);               // 4096 nA range, 400 Hz (/4 = 100 Hz), 18 bit
  ok &= writeReg(0x0C, LED_CURRENT);        // red LED
  ok &= writeReg(0x0D, LED_CURRENT);        // infrared LED
  ok &= writeReg(0x04, 0);                  // clear FIFO pointers
  ok &= writeReg(0x05, 0);
  ok &= writeReg(0x06, 0);
  ok &= writeReg(0x09, 0x03);               // red + infrared mode
  return ok;
}

void sendSample(uint32_t value) {
  Serial.print(F("D,"));
  Serial.print(millis());
  Serial.print(',');
  Serial.println(value);
}

void pollMax30102() {
  uint8_t ptr[3];  // write pointer, overflow count, read pointer
  if (!readRegs(0x04, ptr, 3)) {
    ready = false;  // unplugged or loose wire: go back to searching
    return;
  }
  if (((ptr[0] - ptr[2]) & 0x1F) == 0) return;  // nothing new yet
  uint8_t b[6];
  if (!readRegs(0x07, b, 6)) {
    ready = false;
    return;
  }
  // Bytes 0-2 are red, 3-5 infrared. Infrared gives the cleaner pulse.
  sendSample((((uint32_t)b[3] << 16) | ((uint32_t)b[4] << 8) | b[5]) & 0x3FFFF);
}

void setup() {
  Serial.begin(115200);
#if !USE_ANALOG_SENSOR
  Wire.begin();
  Wire.setClock(100000);
#endif
}

void loop() {
  uint32_t now = millis();

#if USE_ANALOG_SENSOR
  ready = true;
  if (micros() - lastSample >= SAMPLE_US) {
    lastSample += SAMPLE_US;
    sendSample(analogRead(ANALOG_PIN));
  }
#else
  if (ready) {
    pollMax30102();
    delay(1);
  } else if (now - lastTry >= 1000) {
    lastTry = now;
    ready = startMax30102();
    if (!ready) Serial.println(F("E,no-sensor"));
  }
#endif

  if (ready && now - lastHello >= 2000) {
    lastHello = now;
#if USE_ANALOG_SENSOR
    Serial.println(F("H,1,analog"));
#else
    Serial.println(F("H,1,max30102"));
#endif
  }
}
