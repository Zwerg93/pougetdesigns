export interface CameraConfig {
  viewWidth: number;
  viewHeight: number;
  /** Size of the dead zone box in the middle of the view in which the target can move freely. */
  deadzoneWidth: number;
  deadzoneHeight: number;
}

export interface CameraPos {
  x: number;
  y: number;
}

/**
 * Clamp one camera axis to the world. If the world is smaller than the view, it is centred
 * (the camera position becomes negative).
 */
export function clampAxis(pos: number, viewSize: number, worldSize: number): number {
  if (worldSize <= viewSize) return (worldSize - viewSize) / 2;
  return Math.min(Math.max(pos, 0), worldSize - viewSize);
}

/** Move one axis just enough that the target stays inside the dead zone. */
export function followAxis(pos: number, target: number, viewSize: number, deadzone: number): number {
  const minEdge = pos + (viewSize - deadzone) / 2;
  const maxEdge = pos + (viewSize + deadzone) / 2;
  if (target < minEdge) return target - (viewSize - deadzone) / 2;
  if (target > maxEdge) return target - (viewSize + deadzone) / 2;
  return pos;
}

/** Follow a target point (e.g. the player centre) with dead zone and clamping at the world bounds. */
export function followCamera(
  cam: CameraPos,
  targetX: number,
  targetY: number,
  worldWidth: number,
  worldHeight: number,
  cfg: CameraConfig,
): CameraPos {
  const x = followAxis(cam.x, targetX, cfg.viewWidth, cfg.deadzoneWidth);
  const y = followAxis(cam.y, targetY, cfg.viewHeight, cfg.deadzoneHeight);
  return {
    x: clampAxis(x, cfg.viewWidth, worldWidth),
    y: clampAxis(y, cfg.viewHeight, worldHeight),
  };
}

/** Centre the camera on a target (e.g. right after entering a level), clamped. */
export function centerCamera(
  targetX: number,
  targetY: number,
  worldWidth: number,
  worldHeight: number,
  cfg: CameraConfig,
): CameraPos {
  return {
    x: clampAxis(targetX - cfg.viewWidth / 2, cfg.viewWidth, worldWidth),
    y: clampAxis(targetY - cfg.viewHeight / 2, cfg.viewHeight, worldHeight),
  };
}

/**
 * Scale + centring of the internal resolution inside the display canvas.
 * Integer scaling (crisp pixels) is used whenever it fills at least 85 % of the available space;
 * otherwise (small screens, e.g. 1.4× on phones, or below 1×) the scale becomes fractional.
 */
export function computeViewport(
  displayWidth: number,
  displayHeight: number,
  viewWidth: number,
  viewHeight: number,
): { scale: number; offsetX: number; offsetY: number } {
  const fit = Math.min(displayWidth / viewWidth, displayHeight / viewHeight);
  const whole = Math.floor(fit);
  const scale = whole >= 1 && whole / fit >= 0.85 ? whole : Math.max(fit, 0.01);
  return {
    scale,
    offsetX: Math.floor((displayWidth - viewWidth * scale) / 2),
    offsetY: Math.floor((displayHeight - viewHeight * scale) / 2),
  };
}
