import { useEffect, useRef } from "react";

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseVx: number;
  baseVy: number;
  radius: number;
  depth: number;
  twinkle: number;
};

type Spark = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  size: number;
  color: string;
};

const TAU = Math.PI * 2;

const MAX_LINK_DISTANCE = 112;

const POINTER_RADIUS = 160;

const MIN_PARTICLE_COUNT = 24;

const MAX_PARTICLE_COUNT = 160;

const PARTICLE_AREA_PER_PARTICLE = 7000;

const PARTICLE_COUNT_HYSTERESIS = 0.15;

function getParticleCount(width: number, height: number): number {
  const areaCount = Math.round((width * height) / PARTICLE_AREA_PER_PARTICLE);

  return Math.min(MAX_PARTICLE_COUNT, Math.max(MIN_PARTICLE_COUNT, areaCount));
}

function createParticles(width: number, height: number, count: number): Particle[] {
  const particles: Particle[] = [];

  for (let index = 0; index < count; index += 1) {
    const angle = Math.random() * TAU;
    const speed = 0.08 + Math.random() * 0.24;
    const vx = Math.cos(angle) * speed;
    const vy = Math.sin(angle) * speed;

    particles.push({
      x: Math.random() * width,
      y: Math.random() * height,
      vx,
      vy,
      baseVx: vx,
      baseVy: vy,
      radius: 1.7 + Math.random() * 2.6,
      depth: 0.45 + Math.random() * 0.55,
      twinkle: Math.random() * TAU,
    });
  }

  return particles;
}

export default function ParticleField() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;

    if (canvas === null) return;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const context = canvas.getContext("2d");

    if (context === null) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let particles: Particle[] = [];
    let sparks: Spark[] = [];
    let mainColor = "#00f0ff";
    let accentColor = "#fcee0a";
    let thirdColor = "#ff0055";
    let animationFrame = 0;
    let lastTime = 0;
    const pointer = { x: 0, y: 0, active: false };

    const syncColors = () => {
      const styles = getComputedStyle(document.documentElement);

      mainColor = styles.getPropertyValue("--clr-cyan").trim() || "#00f0ff";
      accentColor = styles.getPropertyValue("--clr-yellow").trim() || "#fcee0a";
      thirdColor = styles.getPropertyValue("--clr-magenta").trim() || "#ff0055";
    };

    const resizeParticles = (previousWidth: number, previousHeight: number) => {
      const scaleX = width / previousWidth;
      const scaleY = height / previousHeight;

      for (const particle of particles) {
        particle.x *= scaleX;
        particle.y *= scaleY;
      }

      for (const spark of sparks) {
        spark.x *= scaleX;
        spark.y *= scaleY;
      }

      const targetCount = getParticleCount(width, height);
      const countDelta = targetCount - particles.length;
      const relativeChange = Math.abs(countDelta) / Math.max(1, particles.length);

      if (relativeChange < PARTICLE_COUNT_HYSTERESIS) return;

      if (countDelta > 0) {
        particles.push(...createParticles(width, height, countDelta));
      } else {
        particles.length = targetCount;
      }
    };

    const setupCanvas = () => {
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextWidth = window.innerWidth;
      const nextHeight = window.innerHeight;

      if (nextWidth <= 0 || nextHeight <= 0) return;

      if (nextWidth === width && nextHeight === height && nextDpr === dpr) return;

      const previousWidth = width;
      const previousHeight = height;

      width = nextWidth;
      height = nextHeight;
      dpr = nextDpr;

      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (previousWidth === 0 || previousHeight === 0) {
        particles = createParticles(width, height, getParticleCount(width, height));
        sparks = [];

        return;
      }

      resizeParticles(previousWidth, previousHeight);
    };

    const spawnBurst = (x: number, y: number) => {
      const palette = [accentColor, mainColor, thirdColor];

      for (let index = 0; index < 18; index += 1) {
        const angle = Math.random() * TAU;
        const speed = 2.2 + Math.random() * 4.6;

        sparks.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          life: 0.8 + Math.random() * 0.4,
          size: 1 + Math.random() * 1.8,
          color: palette[index % palette.length] ?? mainColor,
        });
      }
    };

    const handlePointerMove = (event: PointerEvent) => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.active = true;
    };

    const handlePointerLeave = () => {
      pointer.active = false;
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0) return;

      spawnBurst(event.clientX, event.clientY);
    };

    const drawFrame = (time: number) => {
      animationFrame = requestAnimationFrame(drawFrame);
      const delta = lastTime === 0 ? 1 : Math.min(2, (time - lastTime) / 16.667);

      lastTime = time;
      context.clearRect(0, 0, width, height);
      context.lineWidth = 4.0;

      for (const particle of particles) {
        particle.vx += (particle.baseVx - particle.vx) * 0.022 * delta;
        particle.vy += (particle.baseVy - particle.vy) * 0.022 * delta;

        if (pointer.active) {
          const dx = particle.x - pointer.x;
          const dy = particle.y - pointer.y;
          const distance = Math.hypot(dx, dy);

          if (distance > 0.01 && distance < POINTER_RADIUS) {
            const force = (1 - distance / POINTER_RADIUS) * 0.09 * delta;

            particle.vx += (dx / distance) * force;
            particle.vy += (dy / distance) * force;
          }
        }

        particle.x += particle.vx * delta;
        particle.y += particle.vy * delta;

        if (particle.x < -24) {
          particle.x = width + 24;
        } else if (particle.x > width + 24) {
          particle.x = -24;
        }

        if (particle.y < -24) {
          particle.y = height + 24;
        } else if (particle.y > height + 24) {
          particle.y = -24;
        }
      }

      for (let firstIndex = 0; firstIndex < particles.length; firstIndex += 1) {
        const first = particles[firstIndex];

        if (first === undefined) continue;

        for (let secondIndex = firstIndex + 1; secondIndex < particles.length; secondIndex += 1) {
          const second = particles[secondIndex];

          if (second === undefined) continue;

          const dx = first.x - second.x;
          const dy = first.y - second.y;
          const distanceSquared = dx * dx + dy * dy;

          if (distanceSquared > MAX_LINK_DISTANCE * MAX_LINK_DISTANCE) continue;

          const distance = Math.sqrt(distanceSquared);
          const alpha = (1 - distance / MAX_LINK_DISTANCE) * 0.21;

          if (alpha < 0.008) continue;

          context.globalAlpha = alpha;
          context.strokeStyle = mainColor;
          context.beginPath();
          context.moveTo(first.x, first.y);
          context.lineTo(second.x, second.y);
          context.stroke();
        }
      }

      if (pointer.active) {
        for (const particle of particles) {
          const dx = particle.x - pointer.x;
          const dy = particle.y - pointer.y;
          const distance = Math.hypot(dx, dy);

          if (distance > POINTER_RADIUS) continue;

          const alpha = (1 - distance / POINTER_RADIUS) * 0.4 * particle.depth;

          context.globalAlpha = alpha;
          context.strokeStyle = accentColor;
          context.beginPath();
          context.moveTo(pointer.x, pointer.y);
          context.lineTo(particle.x, particle.y);
          context.stroke();
        }
      }

      for (const particle of particles) {
        const twinkle = 0.55 + Math.sin(time * 0.0012 + particle.twinkle) * 0.25;

        context.globalAlpha = Math.max(0.16, twinkle * particle.depth * 1.1);
        context.fillStyle = particle.radius > 2.3 ? accentColor : mainColor;
        context.beginPath();
        context.arc(particle.x, particle.y, particle.radius * particle.depth, 0, TAU);
        context.fill();
      }

      const nextSparks: Spark[] = [];

      for (const spark of sparks) {
        spark.x += spark.vx * delta;
        spark.y += spark.vy * delta;
        spark.vx *= 0.965;
        spark.vy *= 0.965;
        spark.life -= 0.02 * delta;

        if (spark.life <= 0) continue;

        context.globalAlpha = Math.min(1, spark.life * 1.2);
        context.strokeStyle = spark.color;
        context.lineWidth = spark.size;
        context.beginPath();
        context.moveTo(spark.x, spark.y);
        context.lineTo(spark.x - spark.vx * 2.4, spark.y - spark.vy * 2.4);
        context.stroke();
        nextSparks.push(spark);
      }

      sparks = nextSparks;
      context.globalAlpha = 1;
      context.lineWidth = 1.8;
    };

    const themeObserver = new MutationObserver(syncColors);

    syncColors();
    setupCanvas();
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    window.addEventListener("resize", setupCanvas);
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerdown", handlePointerDown, { passive: true });
    document.documentElement.addEventListener("pointerleave", handlePointerLeave);
    animationFrame = requestAnimationFrame(drawFrame);

    return () => {
      cancelAnimationFrame(animationFrame);
      themeObserver.disconnect();
      window.removeEventListener("resize", setupCanvas);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerdown", handlePointerDown);
      document.documentElement.removeEventListener("pointerleave", handlePointerLeave);
    };
  }, []);

  return <canvas ref={canvasRef} className="particle-field" aria-hidden="true" />;
}
