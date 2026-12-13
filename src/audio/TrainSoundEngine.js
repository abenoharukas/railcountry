/**
 * Warm, Deep-Muffled Onboard Cabin Acoustics & Authentic Alstom ONIX 1500 Traction Engine
 *
 * Voiced directly against real passenger-cabin recordings of Nanjing Metro Line 1 / Shanghai Metro
 * Alstom ONIX 1500 EMUs and Japanese Shinkansen / JR Continuous Welded Rail (CWR) saloon audio:
 *
 * 1. Deep, Muffled Cabin Acoustic Envelope (Zero Sharp Highs):
 *    - 90% of cabin acoustic energy sits below 380 Hz ("轰隆隆" cushioned double-skin floor & air-spring
 *      rumble), shaped through cascaded steep lowpass filters (280 Hz & 540 Hz) so there is zero
 *      piercing white-noise hiss or tin-can metallic ringing.
 * 2. Authentic Chinese/Asian Alstom ONIX 1500 / 152 Pitch Contour (Veiled Under Insulated Car Floor):
 *    - Stage 1 (0.3 - 5.5 km/h): Warm ~475 Hz excitation lock fading in smoothly from standstill.
 *    - Stage 2 (5.5 - 11.5 km/h): Characteristic smooth upward glide (475 -> 775 Hz).
 *    - Stage 3 (11.5 - 17.5 km/h): Signature ONIX 1500 step-down & second sweep (585 -> 850 Hz).
 *    - Stage 4 (17.5 - 28 km/h): Drops into warm low-mid synchronous pulse hum (190 -> 310 Hz).
 *    - Stage 5 (28 - 44 km/h): Deep chesty synchronous baritone (140 -> 245 Hz).
 *    - Stage 6 (44+ km/h): Deep 1-pulse fundamental traction & gearbox hum (115 -> 330 Hz),
 *      all veiled behind a steep 640 Hz (-24 dB/oct) insulated cabin-floor lowpass filter.
 * 3. Zero Station-Stop Cutoff:
 *    - Continuous, soothing low-frequency cabin HVAC ventilation & SIV auxiliary room-tone stays
 *      alive across station stops; wheel-rail rumble & traction glide smoothly to 0 over a 0.65s
 *      inertial tail with zero hard gate or sudden silence drop.
 * 4. True Seamless CWR Track (Zero "Horse-Hoof" Loop):
 *    - Smooth, unbroken seamless-rail rolling glide, with only rare, irregular (380 - 540 m mainline
 *      weld/expansion joints or station-throat switches) muffled low-frequency (< 220 Hz) under-floor
 *      "咚·咚" bogie cushion thumps.
 */

const WORKLET_PROCESSOR_CODE = /* js */ `
class AlstomCabinSoundProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'speedKmh', defaultValue: 0, minValue: 0, maxValue: 320, automationRate: 'k-rate' },
      { name: 'vvvfLoad', defaultValue: 0, minValue: 0, maxValue: 1.5, automationRate: 'k-rate' },
      { name: 'fmScale', defaultValue: 1.0, minValue: 0.4, maxValue: 2.2, automationRate: 'k-rate' },
      { name: 'onBridge', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'inTunnel', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'isRide', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' }
    ];
  }

  constructor() {
    super();
    // Inertial smoothed states (zero abrupt jumps even if sim speed snaps!)
    this.smoothSpeed = 0;
    this.smoothLoad = 0;
    this.smoothBridge = 0;
    this.smoothTunnel = 0;

    // 4 micro-detuned traction motors across 2 bogies (pure warm sine/soft-fundamental chorus, zero harsh sawtooth)
    this.motors = [
      { detune: 1.0000, pCarrierL: 0.0, pCarrierH: 0.3, pFund: 0.1, panL: 0.78, panR: 0.38 },
      { detune: 1.0038, pCarrierL: 1.2, pCarrierH: 2.1, pFund: 1.5, panL: 0.38, panR: 0.78 },
      { detune: 0.9966, pCarrierL: 2.7, pCarrierH: 0.9, pFund: 2.9, panL: 0.70, panR: 0.48 },
      { detune: 1.0064, pCarrierL: 4.1, pCarrierH: 3.4, pFund: 4.2, panL: 0.48, panR: 0.70 }
    ];
    this.smoothCarrierHz = 475;
    this.smoothSubGain = 0;
    this.gearPhase = 0;
    this.sivPhase = 0;

    // Cascaded 2-stage (-24 dB/oct) cabin-floor lowpass states for VVVF motor bus (~640 Hz cutoff)
    this.vvvfLp1L = 0; this.vvvfLp2L = 0;
    this.vvvfLp1R = 0; this.vvvfLp2R = 0;

    // Decorrelated stereo brown/pink noise & multi-stage muffled floor filters for CWR track & HVAC
    this.rngL = 0x13579bdf;
    this.rngR = 0x2468ace1;
    this.pinkL0 = 0; this.pinkL1 = 0; this.pinkL2 = 0;
    this.pinkR0 = 0; this.pinkR1 = 0; this.pinkR2 = 0;

    // Deep sub-floor bogie rumble (< 135 Hz) & muffled CWR steel glide (< 360 Hz)
    this.subLp1L = 0; this.subLp2L = 0;
    this.subLp1R = 0; this.subLp2R = 0;
    this.rollLp1L = 0; this.rollLp2L = 0; this.rollHpL = 0;
    this.rollLp1R = 0; this.rollLp2R = 0; this.rollHpR = 0;

    // Continuous living cabin HVAC blower & air-duct room tone (< 240 Hz, never cuts out at stations!)
    this.hvacLp1L = 0; this.hvacLp2L = 0;
    this.hvacLp1R = 0; this.hvacLp2R = 0;
    this.swayPhase1 = 0;
    this.swayPhase2 = 1.9;

    // Soft muffled under-floor CWR joint / switch cushion thumps (pool of 4, strictly < 210 Hz, zero horse-hoof click!)
    this.thumps = Array.from({ length: 4 }, () => ({
      active: false,
      t: 0,
      amp: 0,
      panL: 0.7,
      panR: 0.7,
      phase: 0,
      lp: 0
    }));
    this.nextThump = 0;

    // Gentle muffled pneumatic air-brake sigh (< 480 Hz warm air release, never sharp hiss)
    this.airTimer = 0;
    this.airEnv = 0;
    this.airTarget = 0;
    this.airLp1L = 0; this.airLp2L = 0;
    this.airLp1R = 0; this.airLp2R = 0;

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'thump') {
        const s = this.thumps[this.nextThump];
        this.nextThump = (this.nextThump + 1) % this.thumps.length;
        s.active = true;
        s.t = -Math.max(0, msg.delaySec || 0);
        s.amp = msg.amp || 0.35;
        const pan = msg.pan || 0;
        s.panL = Math.sqrt(0.5 * (1 - pan));
        s.panR = Math.sqrt(0.5 * (1 + pan));
        s.phase = 0;
        s.lp = 0;
      } else if (msg.type === 'air') {
        this.airTimer = msg.duration || 0.75;
        this.airTarget = msg.amp || 0.35;
      }
    };
  }

  process(_inputs, outputs, parameters) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out.length > 1 ? out[1] : out[0];
    const frames = outL.length;
    const sr = sampleRate;
    const dt = 1 / sr;
    const TWO_PI = 6.283185307179586;

    const targetSpd = parameters.speedKmh[0];
    const targetLoad = parameters.vvvfLoad[0];
    const fmScale = parameters.fmScale[0];
    const targetBridge = parameters.onBridge[0];
    const targetTunnel = parameters.inTunnel[0];
    const isRide = parameters.isRide[0];

    // Long, heavy inertial smoothing (~0.45s deceleration tail) prevents ANY sudden silence jump when stopping!
    const spdAlpha = targetSpd < this.smoothSpeed
      ? 1 - Math.exp(-dt / 0.42)
      : 1 - Math.exp(-dt / 0.16);
    const loadAlpha = targetLoad < this.smoothLoad
      ? 1 - Math.exp(-dt / 0.36)
      : 1 - Math.exp(-dt / 0.14);
    const envAlpha = 1 - Math.exp(-dt / 0.25);

    // Precompute 1-pole filter coefficients for muffled double-glazed cabin acoustics
    const cut640 = 1 - Math.exp((-TWO_PI * 640) / sr);
    const cut120 = 1 - Math.exp((-TWO_PI * 118) / sr);
    const cut220 = 1 - Math.exp((-TWO_PI * 215) / sr);
    const cut420 = 1 - Math.exp((-TWO_PI * 420) / sr);

    for (let i = 0; i < frames; i++) {
      this.smoothSpeed += (targetSpd - this.smoothSpeed) * spdAlpha;
      this.smoothLoad += (targetLoad - this.smoothLoad) * loadAlpha;
      this.smoothBridge += (targetBridge - this.smoothBridge) * envAlpha;
      this.smoothTunnel += (targetTunnel - this.smoothTunnel) * envAlpha;

      const spd = this.smoothSpeed;
      // Normalize speed into Alstom ONIX 1500 traction progression (km/h equivalent on 80 km/h metro scale)
      const eqSpd = spd * fmScale;
      const fm = eqSpd * 1.35; // Stator electrical fundamental (0 -> ~108 Hz)

      // Decorrelated stereo pink noise
      this.rngL = (this.rngL * 1664525 + 1013904223) >>> 0;
      this.rngR = (this.rngR * 1664525 + 1013904223) >>> 0;
      const wL = (this.rngL / 4294967295) * 2 - 1;
      const wR = (this.rngR / 4294967295) * 2 - 1;

      this.pinkL0 = 0.99765 * this.pinkL0 + wL * 0.099046;
      this.pinkL1 = 0.96300 * this.pinkL1 + wL * 0.296516;
      this.pinkL2 = 0.57000 * this.pinkL2 + wL * 1.052691;
      const pL = (this.pinkL0 + this.pinkL1 + this.pinkL2 + wL * 0.1848) * 0.20;

      this.pinkR0 = 0.99765 * this.pinkR0 + wR * 0.099046;
      this.pinkR1 = 0.96300 * this.pinkR1 + wR * 0.296516;
      this.pinkR2 = 0.57000 * this.pinkR2 + wR * 1.052691;
      const pR = (this.pinkR0 + this.pinkR1 + this.pinkR2 + wR * 0.1848) * 0.20;

      // =====================================================================
      // 1. CONTINUOUS CABIN HVAC & SIV ROOM TONE (NEVER CUTS OFF AT STATIONS!)
      // =====================================================================
      this.hvacLp1L += (pL - this.hvacLp1L) * cut220;
      this.hvacLp2L += (this.hvacLp1L - this.hvacLp2L) * cut220;
      this.hvacLp1R += (pR - this.hvacLp1R) * cut220;
      this.hvacLp2R += (this.hvacLp1R - this.hvacLp2R) * cut220;

      this.sivPhase = (this.sivPhase + TWO_PI * 98.0 * dt) % TWO_PI;
      const sivPurr = Math.sin(this.sivPhase) * 0.0055;
      const cabinRoomGain = isRide > 0.5 ? 1.0 : 0.25;
      let mixL = (this.hvacLp2L * 0.14 + sivPurr) * cabinRoomGain;
      let mixR = (this.hvacLp2R * 0.14 + sivPurr) * cabinRoomGain;

      // =====================================================================
      // 2. DEEP, MUFFLED SEAMLESS-RAIL (CWR) FLOOR RUMBLE ("轰隆隆——")
      // =====================================================================
      // Continuous smooth fade from 0 km/h upward (zero hard threshold!)
      const rollEnv = Math.min(1.35, Math.pow(Math.max(0, spd) / 62.0, 0.88));
      if (rollEnv > 0.0002) {
        this.swayPhase1 = (this.swayPhase1 + TWO_PI * (0.75 + spd * 0.01) * dt) % TWO_PI;
        this.swayPhase2 = (this.swayPhase2 + TWO_PI * (1.85 + spd * 0.015) * dt) % TWO_PI;
        const swayL = 0.86 + 0.14 * Math.sin(this.swayPhase1) + 0.07 * Math.cos(this.swayPhase2);
        const swayR = 0.86 - 0.14 * Math.sin(this.swayPhase1) + 0.07 * Math.sin(this.swayPhase2);

        // (a) Deep cushioned bogie & air-spring bass rumble (40 - 125 Hz)
        this.subLp1L += (pL - this.subLp1L) * cut120;
        this.subLp2L += (this.subLp1L - this.subLp2L) * cut120;
        this.subLp1R += (pR - this.subLp1R) * cut120;
        this.subLp2R += (this.subLp1R - this.subLp2R) * cut120;

        // (b) Muffled CWR steel-rail rolling body (120 - 390 Hz, steep -24 dB/oct rolloff above ~360 Hz)
        const rollCut = Math.min(0.068, (TWO_PI * (210 + spd * 1.45)) / sr);
        this.rollLp1L += (pL - this.rollLp1L) * rollCut;
        this.rollLp2L += (this.rollLp1L - this.rollLp2L) * rollCut;
        this.rollHpL += (this.rollLp2L - this.rollHpL) * 0.010;
        const cwrMidL = this.rollLp2L - this.rollHpL;

        this.rollLp1R += (pR - this.rollLp1R) * rollCut;
        this.rollLp2R += (this.rollLp1R - this.rollLp2R) * rollCut;
        this.rollHpR += (this.rollLp2R - this.rollHpR) * 0.010;
        const cwrMidR = this.rollLp2R - this.rollHpR;

        // Viaduct hollow low-mid warmth & tunnel enclosed bass boom
        const envMul = 1.0 + this.smoothBridge * 0.22 + this.smoothTunnel * 0.42;
        const subBoom = 0.56 + this.smoothBridge * 0.18 + this.smoothTunnel * 0.28;

        mixL += (this.subLp2L * subBoom * swayL + cwrMidL * 0.44) * rollEnv * envMul;
        mixR += (this.subLp2R * subBoom * swayR + cwrMidR * 0.44) * rollEnv * envMul;
      }

      // =====================================================================
      // 3. AUTHENTIC ALSTOM ONIX 1500 TRACTION CONTOUR (VEILED & WARM!)
      // =====================================================================
      // Matched to Nanjing Line 1 / Shanghai AC06/03A01 real saloon recordings:
      // Warm mid-register startup glide (475 -> 775 Hz, step to 585 -> 850 Hz), then drops
      // into deep, warm bass-baritone synchronous hum (190 -> 310 -> 145 -> 245 -> 120..330 Hz)!
      let targetCarrierHz;
      let sidebandOffsetHz;
      let isAsyncStage = false;
      if (eqSpd < 5.5) {
        targetCarrierHz = 470;
        sidebandOffsetHz = Math.max(1.5, fm * 0.9);
        isAsyncStage = true;
      } else if (eqSpd < 11.8) {
        const u = (eqSpd - 5.5) / 6.3;
        targetCarrierHz = 470 + u * 295; // 470 -> 765 Hz smooth Alstom sweep 1
        sidebandOffsetHz = fm * 1.1;
        isAsyncStage = true;
      } else if (eqSpd < 18.0) {
        const u = (eqSpd - 11.8) / 6.2;
        targetCarrierHz = 585 + u * 255; // 585 -> 840 Hz signature Alstom step-back & sweep 2
        sidebandOffsetHz = fm * 1.25;
        isAsyncStage = true;
      } else if (eqSpd < 28.5) {
        // Synchronous mid-low pulse mode (warm ~195 -> 308 Hz)
        targetCarrierHz = eqSpd * 10.8;
        sidebandOffsetHz = fm * 0.5;
      } else if (eqSpd < 43.0) {
        // Synchronous baritone pulse mode (deep ~150 -> 228 Hz)
        targetCarrierHz = eqSpd * 5.3;
        sidebandOffsetHz = fm * 0.35;
      } else {
        // High-speed 1-pulse fundamental traction & gearbox hum (~128 -> 330 Hz)
        targetCarrierHz = Math.min(350, 42 + eqSpd * 2.15);
        sidebandOffsetHz = 2.2;
      }

      // Smooth carrier glide (~28ms slew -> musical step without digital pop/click)
      this.smoothCarrierHz += (targetCarrierHz - this.smoothCarrierHz) * 0.0011;

      const motionFade = Math.min(1.0, spd / 1.8);
      const effLoad = this.smoothLoad * motionFade;
      if (effLoad > 0.0004) {
        let rawVvvfL = 0;
        let rawVvvfR = 0;
        // High notes naturally attenuated by car floor insulation compared to warm low synchronous notes
        const asyncFloorAtten = isAsyncStage ? (0.48 - Math.max(0, this.smoothCarrierHz - 500) * 0.00038) : 0.82;
        const fundHzBase = Math.max(22, 24 + eqSpd * 2.35);

        for (let m = 0; m < 4; m++) {
          const mot = this.motors[m];
          const cHz = this.smoothCarrierHz * mot.detune;
          const sb = sidebandOffsetHz * mot.detune;
          const fLo = Math.max(45, cHz - sb);
          const fHi = cHz + sb;
          const fFund = fundHzBase * mot.detune;

          mot.pCarrierL = (mot.pCarrierL + TWO_PI * fLo * dt) % TWO_PI;
          mot.pCarrierH = (mot.pCarrierH + TWO_PI * fHi * dt) % TWO_PI;
          mot.pFund = (mot.pFund + TWO_PI * fFund * dt) % TWO_PI;

          // Pure warm sine sidebands + deep fundamental motor/gear body (ZERO sawtooth/square buzz!)
          const inverterTone = (Math.sin(mot.pCarrierL) * 0.52 + Math.sin(mot.pCarrierH) * 0.44) * asyncFloorAtten;
          const motorBody = (Math.sin(mot.pFund) * 0.68 + Math.sin(2.0 * mot.pFund) * 0.16) * 0.55;
          const sig = inverterTone + motorBody;

          rawVvvfL += sig * mot.panL;
          rawVvvfR += sig * mot.panR;
        }

        // Helical reduction gearbox warm low-mid hum (continuous across acceleration & cruising)
        const gearHz = Math.min(390, 36 + spd * 2.45);
        this.gearPhase = (this.gearPhase + TWO_PI * gearHz * dt) % TWO_PI;
        const gearHum = Math.sin(this.gearPhase) * 0.22 * Math.min(1.0, spd / 24.0);

        const preLpL = (rawVvvfL * 0.25 + gearHum) * effLoad * 0.145;
        const preLpR = (rawVvvfR * 0.25 + gearHum) * effLoad * 0.145;

        // Steep 2-pole (-12 to -24 dB/oct) 640 Hz cabin floor insulation lowpass -> warm, muffled, zero piercing highs!
        this.vvvfLp1L += (preLpL - this.vvvfLp1L) * cut640;
        this.vvvfLp2L += (this.vvvfLp1L - this.vvvfLp2L) * cut640;
        this.vvvfLp1R += (preLpR - this.vvvfLp1R) * cut640;
        this.vvvfLp2R += (this.vvvfLp1R - this.vvvfLp2R) * cut640;

        mixL += this.vvvfLp2L;
        mixR += this.vvvfLp2R;
      }

      // =====================================================================
      // 4. RARE, MUFFLED UNDER-FLOOR CWR WELD / SWITCH THUMP ("咚·咚", < 210 Hz)
      // =====================================================================
      for (let k = 0; k < 4; k++) {
        const th = this.thumps[k];
        if (!th.active) continue;
        th.t += dt;
        if (th.t < 0) continue;
        if (th.t > 0.22) {
          th.active = false;
          continue;
        }
        const t = th.t;
        // Soft rubber-air-spring muffled floor thud (76 Hz -> 42 Hz + low-passed 160 Hz cushion, zero sharp click!)
        const fThud = 42 + 36 * Math.exp(-t * 28);
        th.phase += TWO_PI * fThud * dt;
        th.lp += (pL - th.lp) * cut220;
        const env = Math.sin(Math.min(1, t / 0.009) * 1.5708) * Math.exp(-t * 22);
        const cushionThud = (Math.sin(th.phase) * 0.62 + th.lp * 0.85) * env * th.amp * 0.22;
        mixL += cushionThud * th.panL;
        mixR += cushionThud * th.panR;
      }

      // =====================================================================
      // 5. SOFT MUFFLED PNEUMATIC AIR-BRAKE RELEASE SIGH (< 420 Hz)
      // =====================================================================
      if (this.airTimer > 0) {
        this.airTimer -= dt;
        this.airEnv += (this.airTarget - this.airEnv) * 0.0025;
      } else {
        this.airEnv *= 0.9993;
      }
      if (this.airEnv > 0.0004) {
        this.airLp1L += (pL - this.airLp1L) * cut420;
        this.airLp2L += (this.airLp1L - this.airLp2L) * cut420;
        this.airLp1R += (pR - this.airLp1R) * cut420;
        this.airLp2R += (this.airLp1R - this.airLp2R) * cut420;
        mixL += this.airLp2L * this.airEnv * 0.14;
        mixR += this.airLp2R * this.airEnv * 0.14;
      }

      outL[i] = Math.tanh(mixL);
      outR[i] = Math.tanh(mixR);
    }

    return true;
  }
}

registerProcessor('alstom-cabin-sound-processor', AlstomCabinSoundProcessor);
`;

export class TrainSoundEngine {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this._building = false;
    this._built = false;
    this._useFallback = false;

    this.workletNode = null;
    this.masterGain = null;
    this.cabinMuffleFilter = null;
    this.tunnelSendGain = null;

    // Fallback nodes for headless test mocks without AudioWorklet
    this.oscSideLo = null;
    this.oscSideHi = null;
    this.vvvfGain = null;

    // Active train kinematic & irregular CWR weld-joint tracking
    this._activeTrainId = null;
    this._prevSpeedKmh = 0;
    this._smoothedAccel = 0;
    this._smoothedVvvfLoad = 0;
    this._nextWeldJointS = null;
    this._lastJointDir = 1;
    this._lastThumpTimeSec = 0;
    this._wasStopped = true;
    this._wasBraking = false;

    this.currentStageLabel = '静音待命';

    this._unlockBound = () => this.unlock();
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this._unlockBound, { passive: true });
      window.addEventListener('keydown', this._unlockBound, { passive: true });
    }
  }

  /**
   * Diffuse, non-metallic stereo Concrete Tunnel & Underpass Acoustic Space IR (0.82s).
   * Purely exponentially damped warm low-mid diffuse air reflections (< 750 Hz) — zero ringing sine modes!
   */
  _createWarmTunnelSpaceIR(ctx) {
    const dur = 0.82;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let seed = ch === 0 ? 0x517cc1b7 : 0x27220a95;
      let lp1 = 0;
      let lp2 = 0;
      for (let i = 0; i < len; i++) {
        const t = i / ctx.sampleRate;
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const white = (seed / 0xffffffff) * 2 - 1;
        // Heavy high-frequency absorption so tunnel reverb is deep, warm and muffled
        const cut = Math.max(0.025, 0.14 * Math.exp(-t * 2.6));
        lp1 += (white - lp1) * cut;
        lp2 += (lp1 - lp2) * cut;
        const env = Math.min(1, t / 0.018) * Math.exp(-t * 4.6);
        data[i] = lp2 * env * 0.42;
      }
    }
    return buf;
  }

  async _initAudioGraph() {
    if (this._built || this._building) return;
    if (typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this._building = true;
    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 14;
      compressor.ratio.value = 3.5;
      compressor.attack.value = 0.010;
      compressor.release.value = 0.18;
      compressor.connect(ctx.destination);

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = 0.0;

      // Deep cushioned cabin bass warmth (+4.5 dB below 145 Hz)
      const bassShelf = ctx.createBiquadFilter();
      bassShelf.type = 'lowshelf';
      bassShelf.frequency.value = 145;
      bassShelf.gain.value = 4.5;

      // Final double-glazed cabin insulation lowpass (rolls off everything above ~1050 Hz smoothly!)
      this.cabinMuffleFilter = ctx.createBiquadFilter();
      this.cabinMuffleFilter.type = 'lowpass';
      this.cabinMuffleFilter.frequency.value = 1080;
      this.cabinMuffleFilter.Q.value = 0.52;

      bassShelf.connect(this.cabinMuffleFilter);
      this.cabinMuffleFilter.connect(this.masterGain);
      this.masterGain.connect(compressor);

      const sourceSum = ctx.createGain();
      sourceSum.gain.value = 1.0;
      sourceSum.connect(bassShelf);

      if (typeof ctx.createConvolver === 'function') {
        const tunnelConvolver = ctx.createConvolver();
        tunnelConvolver.buffer = this._createWarmTunnelSpaceIR(ctx);
        this.tunnelSendGain = ctx.createGain();
        this.tunnelSendGain.gain.value = 0.08;
        sourceSum.connect(this.tunnelSendGain);
        this.tunnelSendGain.connect(tunnelConvolver);
        tunnelConvolver.connect(bassShelf);
      } else {
        this.tunnelSendGain = ctx.createGain();
        this.tunnelSendGain.gain.value = 0.08;
      }

      let workletLoaded = false;
      if (ctx.audioWorklet && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
        try {
          const blob = new Blob([WORKLET_PROCESSOR_CODE], { type: 'application/javascript' });
          const url = URL.createObjectURL(blob);
          await ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          this.workletNode = new AudioWorkletNode(ctx, 'alstom-cabin-sound-processor', {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2]
          });
          this.workletNode.connect(sourceSum);
          workletLoaded = true;
        } catch {
          workletLoaded = false;
        }
      }

      if (!workletLoaded) {
        this._useFallback = true;
        this.vvvfGain = ctx.createGain();
        this.vvvfGain.gain.value = 0.0;
        this.oscSideLo = ctx.createOscillator();
        this.oscSideHi = ctx.createOscillator();
        this.oscSideLo.type = 'sine';
        this.oscSideHi.type = 'sine';
        this.oscSideLo.connect(this.vvvfGain);
        this.oscSideHi.connect(this.vvvfGain);
        this.vvvfGain.connect(sourceSum);
        this.oscSideLo.start();
        this.oscSideHi.start();
      }

      this._built = true;
    } finally {
      this._building = false;
    }
  }

  unlock() {
    if (!this._built && !this._building) {
      this._initAudioGraph();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (this.enabled) {
      this.unlock();
    } else if (this._built && this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.08);
    }
    return this.enabled;
  }

  toggleEnabled() {
    return this.setEnabled(!this.enabled);
  }

  triggerPneumaticRelease(amp = 0.36, duration = 0.72) {
    if (!this.enabled) return;
    this.unlock();
    if (this.workletNode?.port) {
      this.workletNode.port.postMessage({ type: 'air', amp, duration });
    }
  }

  /**
   * Emits a subtle, muffled under-floor "咚·咚" bogie cushion thump across a rare CWR expansion joint or switch.
   */
  _emitMuffledCwrThump(speedKmh, isSwitchZone) {
    if (!this.workletNode?.port || !this.ctx) return;
    const now = this.ctx.currentTime;
    if (now - this._lastThumpTimeSec < 0.45) return;
    this._lastThumpTimeSec = now;

    const speedMps = Math.max(1.8, speedKmh / 3.6);
    // Front bogie -> rear bogie (14.5m car bogie spacing) gentle muffled "咚 ... 咚"
    const bogieGapSec = Math.max(0.09, Math.min(0.42, 14.2 / speedMps));
    const amp = Math.min(0.62, (0.20 + Math.min(1.0, speedKmh / 110) * 0.28) * (isSwitchZone ? 1.18 : 0.85));

    this.workletNode.port.postMessage({ type: 'thump', amp, pan: -0.16, delaySec: 0 });
    this.workletNode.port.postMessage({ type: 'thump', amp: amp * 0.84, pan: +0.16, delaySec: bogieGapSec });
  }

  _computeAlstomOnixTelemetry(speedKmh, cls) {
    const isHighSpeed = (cls?.maxSpeedKmh || 100) > 118;
    const isHeavyLoco = Boolean(cls?.isFreight);
    const fmScale = isHeavyLoco ? 0.82 : isHighSpeed ? 0.62 : 1.0;
    const eqSpd = speedKmh * fmScale;

    let hz, stageLabel;
    if (eqSpd < 5.5) {
      hz = 470;
      stageLabel = 'Alstom ONIX · 起步励磁';
    } else if (eqSpd < 11.8) {
      hz = 470 + ((eqSpd - 5.5) / 6.3) * 295;
      stageLabel = 'Alstom ONIX · 异步一阶升频';
    } else if (eqSpd < 18.0) {
      hz = 585 + ((eqSpd - 11.8) / 6.2) * 255;
      stageLabel = 'Alstom ONIX · 异步二阶升频';
    } else if (eqSpd < 28.5) {
      hz = eqSpd * 10.8;
      stageLabel = 'Alstom ONIX · 同步多脉冲';
    } else if (eqSpd < 43.0) {
      hz = eqSpd * 5.3;
      stageLabel = 'Alstom ONIX · 同步低沉牵引';
    } else {
      hz = Math.min(350, 42 + eqSpd * 2.15);
      stageLabel = 'Alstom ONIX · 同步准方波巡航';
    }
    return { fmScale, hz, stageLabel };
  }

  update(dt, simTrain, followMode = 'ride', simTimeMult = 1.0) {
    if (!this._built) {
      if (this.enabled && simTrain && !this._building) {
        this._initAudioGraph();
      }
      return;
    }
    if (!this.ctx || !this.masterGain) return;

    const now = this.ctx.currentTime;
    if (!this.enabled || !simTrain) {
      this.masterGain.gain.setTargetAtTime(0.0, now, 0.12);
      this._activeTrainId = null;
      this.currentStageLabel = this.enabled ? '未锁定列车' : '车内静音';
      return;
    }

    if (this.ctx.state === 'suspended') return;

    const isRide = followMode === 'ride';
    this.masterGain.gain.setTargetAtTime(isRide ? 0.90 : 0.28, now, 0.14);
    this.cabinMuffleFilter.frequency.setTargetAtTime(isRide ? 1050 : 760, now, 0.16);

    const speedKmh = Math.max(0, simTrain.speedKmh || 0);
    const simDt = Math.max(0.004, dt * Math.max(0.5, simTimeMult));

    if (this._activeTrainId !== simTrain.id) {
      this._activeTrainId = simTrain.id;
      this._prevSpeedKmh = speedKmh;
      this._smoothedAccel = 0;
      this._nextWeldJointS = null;
      this._wasStopped = speedKmh < 0.25;
      this._wasBraking = false;
    }

    const rawAccel = (speedKmh - this._prevSpeedKmh) / simDt;
    this._prevSpeedKmh = speedKmh;
    this._smoothedAccel += (rawAccel - this._smoothedAccel) * (1 - Math.exp(-5.0 * dt));

    const isStoppedNow = speedKmh < 0.20 && simTrain.state === 'dwelling';
    if (this._wasStopped && speedKmh > 0.35) {
      this.triggerPneumaticRelease(0.34, 0.70);
      this._wasStopped = false;
    } else if (isStoppedNow) {
      this._wasStopped = true;
    }

    const wantAccel = (simTrain.targetSpeedKmh ?? speedKmh) > speedKmh + 0.55;
    const isBraking = simTrain.state === 'braking' || this._smoothedAccel < -0.45;
    if (this._wasBraking && speedKmh < 4.5 && speedKmh > 0.5) {
      this.triggerPneumaticRelease(0.24, 0.85);
      this._wasBraking = false;
    } else if (isBraking && speedKmh > 9.0) {
      this._wasBraking = true;
    }

    // Smooth, continuous VVVF traction / regen / cruise load (never snaps to 0 abruptly!)
    let targetVvvfLoad = 0.0;
    if (speedKmh > 0.15) {
      if (wantAccel || this._smoothedAccel > 0.20) {
        const highTaper = speedKmh < 85 ? 1.0 : Math.max(0.42, 1.0 - (speedKmh - 85) / 180);
        targetVvvfLoad = 0.96 * highTaper;
      } else if (isBraking) {
        // Wide, gentle electric-brake fadeout from 13 km/h down to 4.5 km/h (zero step!)
        const cutout = Math.max(0, Math.min(1, (speedKmh - 4.5) / 8.5));
        targetVvvfLoad = 0.72 * cutout;
      } else {
        // Gentle cruise motor/gear hum
        targetVvvfLoad = 0.28 * Math.min(1, speedKmh / 12);
      }
    }
    const loadRate = targetVvvfLoad < this._smoothedVvvfLoad ? 3.2 : 6.5;
    this._smoothedVvvfLoad += (targetVvvfLoad - this._smoothedVvvfLoad) * (1 - Math.exp(-loadRate * dt));

    const inTunnel = Boolean(simTrain.inTunnel);
    const onBridge = Boolean(simTrain.onBridge);
    const onix = this._computeAlstomOnixTelemetry(speedKmh, simTrain.cls);

    if (this.workletNode) {
      const p = this.workletNode.parameters;
      p.get('speedKmh').setValueAtTime(speedKmh, now);
      p.get('vvvfLoad').setValueAtTime(this._smoothedVvvfLoad, now);
      p.get('fmScale').setValueAtTime(onix.fmScale, now);
      p.get('onBridge').setValueAtTime(onBridge ? 1 : 0, now);
      p.get('inTunnel').setValueAtTime(inTunnel ? 1 : 0, now);
      p.get('isRide').setValueAtTime(isRide ? 1 : 0, now);
    } else if (this._useFallback && this.oscSideLo && this.oscSideHi && this.vvvfGain) {
      this.oscSideLo.frequency.setTargetAtTime(onix.hz * 0.985, now, 0.04);
      this.oscSideHi.frequency.setTargetAtTime(onix.hz * 1.015, now, 0.04);
      this.vvvfGain.gain.setTargetAtTime(this._smoothedVvvfLoad * 0.05, now, 0.12);
    }

    if (this.tunnelSendGain) {
      this.tunnelSendGain.gain.setTargetAtTime(inTunnel ? 0.52 : onBridge ? 0.14 : 0.06, now, 0.22);
    }

    // Sparse, Irregular Seamless-Rail (CWR) Expansion Joints & Station-Throat Turnouts (NO horse-hoof loop!)
    if (speedKmh > 6.0 && Number.isFinite(simTrain.centerS)) {
      const s = simTrain.centerS;
      const inSwitchZone = Boolean(simTrain.turnback) || (simTrain.nextStationDistM > 85 && simTrain.nextStationDistM < 230);
      if (this._nextWeldJointS === null || Math.abs(s - this._nextWeldJointS) > 1200) {
        const step = inSwitchZone ? 115 : (360 + ((Math.abs(Math.floor(s)) * 73) % 210));
        this._nextWeldJointS = s + (simTrain.routeDir >= 0 ? step : -step);
        this._lastJointDir = simTrain.routeDir >= 0 ? 1 : -1;
      } else {
        const dir = simTrain.routeDir >= 0 ? 1 : -1;
        if (dir !== this._lastJointDir) {
          this._lastJointDir = dir;
          this._nextWeldJointS = s + dir * 220;
        } else if ((dir > 0 && s >= this._nextWeldJointS) || (dir < 0 && s <= this._nextWeldJointS)) {
          this._emitMuffledCwrThump(speedKmh, inSwitchZone);
          // Next seamless CWR expansion/insulated joint is 360 - 570 m away (~12 - 20s apart!), or ~125 m in throat switch zone
          const nextSpan = inSwitchZone
            ? (115 + ((Math.abs(Math.floor(s)) * 37) % 65))
            : (360 + ((Math.abs(Math.floor(s)) * 97) % 210));
          this._nextWeldJointS = s + dir * nextSpan;
        }
      }
    }

    if (isStoppedNow) {
      this.currentStageLabel = '站台停靠 · 车厢空调';
    } else if (wantAccel || this._smoothedAccel > 0.20) {
      this.currentStageLabel = onix.stageLabel;
    } else if (isBraking && speedKmh >= 5.0) {
      this.currentStageLabel = onix.stageLabel.replace('Alstom ONIX ·', '再生制动 ·');
    } else if (inTunnel) {
      this.currentStageLabel = '隧道低频走行音';
    } else if (onBridge) {
      this.currentStageLabel = '高架无缝轨走行音';
    } else {
      this.currentStageLabel = '无缝钢轨走行音';
    }
  }
}
