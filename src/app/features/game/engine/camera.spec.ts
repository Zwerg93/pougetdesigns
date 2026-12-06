import { centerCamera, clampAxis, computeViewport, followAxis, followCamera, type CameraConfig } from './camera';

const cfg: CameraConfig = { viewWidth: 480, viewHeight: 240, deadzoneWidth: 64, deadzoneHeight: 48 };

describe('camera', () => {
  it('clamps to the level bounds', () => {
    expect(clampAxis(-50, 480, 1000)).toBe(0);
    expect(clampAxis(900, 480, 1000)).toBe(520);
    expect(clampAxis(100, 480, 1000)).toBe(100);
  });

  it('centres levels that are smaller than the view', () => {
    expect(clampAxis(0, 480, 400)).toBe(-40);
    expect(clampAxis(123, 240, 240)).toBe(0);
  });

  it('does not move while the target is inside the dead zone', () => {
    // dead zone for pos 100: [100 + 208, 100 + 272]
    expect(followAxis(100, 320, 480, 64)).toBe(100);
    expect(followAxis(100, 308, 480, 64)).toBe(100);
  });

  it('moves just enough when the target leaves the dead zone', () => {
    expect(followAxis(100, 400, 480, 64)).toBe(400 - 272);
    expect(followAxis(100, 200, 480, 64)).toBe(200 - 208);
  });

  it('follows and clamps in both axes', () => {
    const cam = followCamera({ x: 0, y: 0 }, 1270, 120, 1280, 240, cfg);
    expect(cam.x).toBe(800);
    expect(cam.y).toBe(0);
    const start = followCamera({ x: 500, y: 0 }, 5, 120, 1280, 240, cfg);
    expect(start.x).toBe(0);
  });

  it('centres on spawn', () => {
    expect(centerCamera(640, 120, 1280, 240, cfg)).toEqual({ x: 400, y: 0 });
    expect(centerCamera(10, 120, 1280, 240, cfg)).toEqual({ x: 0, y: 0 });
  });

  it('computes an integer, centred viewport', () => {
    expect(computeViewport(1000, 500, 480, 240)).toEqual({ scale: 2, offsetX: 20, offsetY: 10 });
    expect(computeViewport(1920, 1080, 480, 240)).toEqual({ scale: 4, offsetX: 0, offsetY: 60 });
    const phone = computeViewport(690, 345, 480, 240);
    expect(phone.scale).toBeCloseTo(690 / 480);
    const small = computeViewport(375, 187, 480, 240);
    expect(small.scale).toBeCloseTo(375 / 480);
  });
});
