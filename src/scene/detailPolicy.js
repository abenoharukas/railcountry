// CSS pixels, so changing the render scale doesn't cause an LOD feedback loop.
export function distantTree(pixels, wasDistant) {
  return pixels < (wasDistant ? 11 : 8);
}

// Optional high-DPI interaction mode. Ignore isolated loading spikes and
// restore native resolution only after a quiet interval.
export class InteractionResolution {
  constructor(native) {
    this.native = native;
    this.ratio = native;
    this.slow = 0;
    this.lastInput = -Infinity;
  }
  update(now, elapsed, interacting) {
    if (interacting) {
      this.lastInput = now;
      this.slow = elapsed > 25 ? this.slow + 1 : 0;
      if (this.slow >= 5) this.ratio = Math.min(this.native, 1.25);
    } else if (now - this.lastInput > 400) {
      this.slow = 0;
      this.ratio = this.native;
    }
    return this.ratio;
  }
}
