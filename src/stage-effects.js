import { clamp } from './pitch.js';

const TAU = Math.PI * 2;

export class StageEffects {
  particles = [];
  rings = [];

  constructor(random = Math.random) {
    this.random = random;
  }

  range(min, max) {
    return min + this.random() * (max - min);
  }

  burst(x, y, count, nx, ny, tint, cap) {
    const length = Math.min(count, cap - this.particles.length);
    for (let i = 0; i < length; i++) {
      const direction = this.random() < .5 ? -1 : 1;
      const speed = this.range(60, 340) * direction;
      const angle = this.range(-.9, .9), cos = Math.cos(angle), sin = Math.sin(angle);
      this.particles.push({
        x: x + this.range(-6, 6), y: y + this.range(-6, 6),
        vx: (nx * cos - ny * sin) * speed, vy: (nx * sin + ny * cos) * speed,
        t: 0, life: this.range(.3, .8), length: this.range(3, 9), tint: this.random() < .65 ? '#fff4b8' : tint
      });
    }
  }

  impact(x, y, time, force, tint, count, cap) {
    if (this.rings.length < 32) this.rings.push({ x, y, t0: time, tint, force });
    const length = Math.min(Math.ceil(count), cap - this.particles.length);
    for (let i = 0; i < length; i++) {
      this.particles.push({
        x: x + this.range(-8, 8), y: y + this.range(-8, 8), vx: this.range(-36, 36), vy: this.range(-55, -6),
        t: 0, life: this.range(.36, .76), length: 0, tint
      });
    }
  }

  step(dt, time, cap, reducedMotion) {
    if (reducedMotion) {
      this.particles.length = this.rings.length = 0;
      return;
    }
    if (this.particles.length > cap) this.particles.length = cap;
    const drag = Math.exp(-2.45 * dt);
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.t += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= drag;
      p.vy = p.vy * drag + (p.length ? 70 : -9) * dt;
      if (p.t > p.life) {
        this.particles[i] = this.particles[this.particles.length - 1];
        this.particles.pop();
      }
    }
    while (this.rings[0] && time - this.rings[0].t0 > .45) this.rings.shift();
  }

  draw(ctx, time, scattering, brightness = 1) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.6;
    for (const p of this.particles) {
      ctx.globalAlpha = (1 - p.t / p.life) * brightness;
      ctx.beginPath();
      if (p.length) {
        const speed = Math.hypot(p.vx, p.vy) || 1;
        ctx.strokeStyle = p.tint;
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx / speed * p.length, p.y - p.vy / speed * p.length);
        ctx.stroke();
      } else {
        ctx.fillStyle = p.tint;
        ctx.arc(p.x, p.y, 1.4, 0, TAU);
        ctx.fill();
      }
    }
    for (const ring of this.rings) {
      const k = clamp((time - ring.t0) / .45, 0, 1);
      const radius = 6 + (17 + 15 * ring.force) * (1 - (1 - k) ** 2);
      ctx.globalAlpha = (1 - k) * .8 * brightness;
      ctx.strokeStyle = ring.tint;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, radius, 0, TAU);
      ctx.stroke();
      if (scattering && k > .15) {
        ctx.globalAlpha *= .36;
        ctx.beginPath();
        ctx.arc(ring.x, ring.y, radius * .64, 0, TAU);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}
