// NoBoundz private friend-tracker test.
// Geometry-scaled colour mask -> vertical gap repair -> scored fill candidate
// -> sticky meter lock -> row-measured fill height -> one exact Timing trigger.

let canvas, context, lock = null;
let latched = false, activeShotId = 0, lockMissFrames = 0;
let previousFillHeight = 0, previousTime = 0, velocity = 0, workerAverageMs = 0;
let profileColours = [];

const geometry = { minWidth: 23, maxWidth: 30, minHeight: 8, maxHeight: 165, minAspect: 1 };
const builtInColours = [
  { low: [190, 0, 190], high: [255, 70, 255] },
  { low: [185, 185, 0], high: [255, 255, 75] },
  { low: [185, 0, 0], high: [255, 75, 75] },
  { low: [185, 90, 0], high: [255, 200, 75] },
  { low: [0, 70, 185], high: [90, 210, 255] },
  { low: [230, 230, 230], high: [255, 255, 255] }
];
const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));

function resetState(clearLock = true) {
  latched = false; previousFillHeight = 0; previousTime = 0; velocity = 0;
  if (clearLock) { lock = null; lockMissFrames = 0; }
}

function colourMatches(red, green, blue, fillRgb, tolerance, useLibrary) {
  if (Math.abs(red - fillRgb[0]) <= tolerance && Math.abs(green - fillRgb[1]) <= tolerance &&
      Math.abs(blue - fillRgb[2]) <= tolerance) return true;
  if (!useLibrary) return false;
  // Preserve magenta through capture compression/HDR brightness changes.
  if (red >= 120 && blue >= 120 && green <= Math.min(red, blue) * .58 &&
      Math.abs(red - blue) <= 105) return true;
  const ranges = profileColours.length ? profileColours : builtInColours;
  return ranges.some(range => red >= range.low[0] && red <= range.high[0] &&
    green >= range.low[1] && green <= range.high[1] && blue >= range.low[2] && blue <= range.high[2]);
}

function createMask(pixels, width, height, fillRgb, tolerance, useLibrary) {
  const mask = new Uint8Array(width * height);
  let colouredPixels = 0;
  for (let pixel = 0, offset = 0; pixel < mask.length; pixel++, offset += 4) {
    if (!colourMatches(pixels[offset], pixels[offset + 1], pixels[offset + 2], fillRgb, tolerance, useLibrary)) continue;
    mask[pixel] = 1; colouredPixels++;
  }
  return { mask, colouredPixels };
}

function bridgeVerticalGaps(mask, width, height, gapPixels) {
  if (gapPixels < 2) return;
  for (let x = 0; x < width; x++) {
    let previous = -1000;
    for (let y = 0; y < height; y++) {
      const index = y * width + x;
      if (!mask[index]) continue;
      const gap = y - previous - 1;
      if (gap > 0 && gap <= gapPixels)
        for (let fillY = previous + 1; fillY < y; fillY++) mask[fillY * width + x] = 1;
      previous = y;
    }
  }
}

function connectedCandidates(mask, width, height, scale, quality) {
  const stack = new Int32Array(mask.length);
  const minWidth = Math.max(2, geometry.minWidth * scale);
  const maxWidth = Math.max(minWidth + 2, geometry.maxWidth * scale + 2);
  const minHeight = Math.max(3, geometry.minHeight * scale);
  const maxHeight = Math.max(minHeight + 4, geometry.maxHeight * scale + 3);
  const candidates = [], minimumArea = quality === 'low' ? 3 : 4;
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue;
    let stackSize = 0, area = 0, left = width, top = height, right = 0, bottom = 0;
    stack[stackSize++] = start; mask[start] = 2;
    while (stackSize) {
      const index = stack[--stackSize], y = Math.floor(index / width), x = index - y * width;
      area++; left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      for (let dy = -1; dy <= 1; dy++) {
        const nextY = y + dy; if (nextY < 0 || nextY >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nextX = x + dx; if (nextX < 0 || nextX >= width) continue;
          const neighbour = nextY * width + nextX;
          if (mask[neighbour] !== 1) continue;
          mask[neighbour] = 2; stack[stackSize++] = neighbour;
        }
      }
    }
    const boxWidth = right - left + 1, boxHeight = bottom - top + 1;
    if (area < minimumArea) continue;
    const occupancy = area / Math.max(1, boxWidth * boxHeight), aspect = boxHeight / Math.max(1, boxWidth);
    const strict = boxWidth >= minWidth && boxWidth <= maxWidth && boxHeight >= minHeight &&
      boxHeight <= maxHeight && aspect >= geometry.minAspect;
    const relaxed = boxWidth >= Math.max(2, minWidth * .45) && boxWidth <= maxWidth * 1.5 &&
      boxHeight >= Math.max(3, minHeight * .45) && boxHeight <= maxHeight * 1.5 && aspect >= 1;
    if ((!strict && !relaxed) || occupancy < (strict ? .30 : .45)) continue;
    const centerX = left + boxWidth * .5, baseY = bottom + 1;
    const idealAspect = geometry.maxHeight / geometry.minWidth;
    const aspectQuality = aspect <= idealAspect ? Math.min(1, aspect / idealAspect) : Math.max(0, 1 - (aspect - idealAspect) / idealAspect);
    const sizeQuality = Math.min(1, area / Math.max(1, maxHeight * maxWidth * .45));
    let score = .42 * occupancy + .28 * aspectQuality + .18 * sizeQuality + (strict ? .12 : 0);
    if (lock) {
      const nearLock = Math.abs(centerX - lock.centerX) <= Math.max(8, lock.width * 2.5) &&
        Math.abs(baseY - lock.baseY) <= Math.max(12, lock.height * .35);
      score += nearLock ? .45 : lockMissFrames < 10 ? -.65 : 0;
    }
    candidates.push({ left, top, width: boxWidth, height: boxHeight, area, occupancy, aspect, centerX, baseY, score });
  }
  return candidates;
}

function measureRows(pixels, width, candidate, fillRgb, tolerance, useLibrary) {
  const margin = Math.max(0, Math.min(Math.floor(candidate.width / 2) - 1, Math.floor(candidate.width * .30)));
  const x0 = candidate.left + margin, x1 = candidate.left + candidate.width - margin;
  let first = -1, last = -1;
  for (let y = candidate.top; y < candidate.top + candidate.height; y++) {
    let rowPixels = 0;
    for (let x = x0; x < x1; x++) {
      const offset = (y * width + x) * 4;
      if (colourMatches(pixels[offset], pixels[offset + 1], pixels[offset + 2], fillRgb, tolerance, useLibrary)) rowPixels++;
    }
    if (rowPixels < Math.min(2, Math.max(1, x1 - x0))) continue;
    if (first < 0) first = y; last = y;
  }
  return first < 0 ? null : { top: first, bottom: last + 1, height: last - first + 1 };
}

function measureInsideLock(pixels, width, height, currentLock, fillRgb, tolerance, useLibrary) {
  if (!currentLock) return null;
  const halfWidth = Math.max(2, Math.round(currentLock.width * .75));
  const x0 = Math.max(0, Math.round(currentLock.centerX) - halfWidth);
  const x1 = Math.min(width, Math.round(currentLock.centerX) + halfWidth);
  const y0 = Math.max(0, Math.round(currentLock.baseY - currentLock.trackHeight));
  const y1 = Math.min(height, Math.round(currentLock.baseY + 2));
  let first = -1, last = -1, overWideRows = 0, matchedRows = 0;
  for (let y = y0; y < y1; y++) {
    let rowPixels = 0;
    for (let x = x0; x < x1; x++) {
      const offset = (y * width + x) * 4;
      if (colourMatches(pixels[offset], pixels[offset + 1], pixels[offset + 2], fillRgb, tolerance, useLibrary)) rowPixels++;
    }
    if (rowPixels < 2) continue;
    matchedRows++;
    if (rowPixels > Math.max(3, currentLock.width * 1.35)) overWideRows++;
    if (first < 0) first = y;
    last = y;
  }
  if (first < 0 || overWideRows > matchedRows * .35) return null;
  return { top: first, bottom: last + 1, height: last - first + 1, x0, x1 };
}

function findGreenReleaseLine(pixels, width, height, candidate, tipY) {
  const half = Math.max(10, Math.round(candidate.width * 3));
  const x0 = Math.max(0, Math.round(candidate.centerX) - half), x1 = Math.min(width, Math.round(candidate.centerX) + half);
  const y0 = Math.max(0, Math.round(candidate.baseY - Math.max(candidate.height * 2.2, 30))), y1 = Math.min(height, tipY + 6);
  let selected = null;
  for (let y = y0; y < y1; y++) {
    let greenPixels = 0;
    for (let x = x0; x < x1; x++) {
      const offset = (y * width + x) * 4, red = pixels[offset], green = pixels[offset + 1], blue = pixels[offset + 2];
      if (green > red + 25 && green > blue + 25 && green > 110) greenPixels++;
    }
    if (greenPixels >= 2 && tipY - y >= Math.max(3, Math.round(candidate.width * .4))) selected = y;
  }
  return selected;
}

self.onmessage = event => {
  const message = event.data || {};
  if (message.action === 'profile' && message.profile) {
    const option = message.profile?.options?.['Large/Side'];
    profileColours = Object.values(option?.color || {}).filter(range => Array.isArray(range?.low) && Array.isArray(range?.high)).map(range => ({
      low: [range.low[2], range.low[1], range.low[0]], high: [range.high[2], range.high[1], range.high[0]]
    }));
    resetState(); return;
  }
  // Reset the shot latch without throwing away a good spatial meter lock.
  // A new shot must acquire its own meter. Retaining the previous lock could
  // keep a one-off court/rim candidate and move the visible box off the bar.
  if (message.action === 'reset') { resetState(true); return; }
  if (message.action !== 'frame' || !message.bitmap) return;

  const started = performance.now(), bitmap = message.bitmap;
  const width = Math.max(1, message.W | 0), height = Math.max(1, message.H | 0);
  if (!canvas || canvas.width !== width || canvas.height !== height) {
    canvas = new OffscreenCanvas(width, height);
    context = canvas.getContext('2d', { alpha: false, willReadFrequently: true, desynchronized: true });
  }
  context.drawImage(bitmap, 0, 0, width, height); bitmap.close();
  const pixels = context.getImageData(0, 0, width, height).data;
  const tolerance = clamp(Math.round(Number(message.tolerance) || 30), 15, 70);
  const fillRgb = Array.isArray(message.fillRgb) ? message.fillRgb : [237, 30, 237];
  const scale = Math.max(.04, Number(message.profileScale) || 1), useLibrary = message.allowProfileColours !== false;
  const quality = message.qualityMode || 'standard', maskResult = createMask(pixels, width, height, fillRgb, tolerance, useLibrary);
  bridgeVerticalGaps(maskResult.mask, width, height, Math.max(2, Math.round(7 * scale)));
  const candidates = connectedCandidates(maskResult.mask, width, height, scale, quality).sort((a, b) => b.score - a.score);
  let candidate = candidates[0] || null;
  if (candidate && candidate.score < .42) candidate = null;
  if (message.shotId && message.shotId !== activeShotId) { activeShotId = message.shotId; latched = false; }

  let measured = candidate ? measureRows(pixels, width, candidate, fillRgb, tolerance, useLibrary) : null;
  if (candidate && !measured) candidate = null;
  if (!candidate && lock) {
    const recovered = measureInsideLock(pixels, width, height, lock, fillRgb, tolerance, useLibrary);
    if (recovered) {
      measured = recovered;
      candidate = { left: recovered.x0, top: recovered.top, width: recovered.x1 - recovered.x0,
        height: recovered.height, area: recovered.height * Math.max(1, recovered.x1 - recovered.x0),
        occupancy: .65, aspect: recovered.height / Math.max(1, recovered.x1 - recovered.x0),
        centerX: lock.centerX, baseY: recovered.bottom, score: .72, recovered: true };
    }
  }
  const releaseLine = candidate && measured ? findGreenReleaseLine(pixels, width, height, candidate, measured.top) : null;
  if (candidate && measured) {
    const authoredTrackHeight = Math.max(20, geometry.maxHeight * scale);
    if (!lock) {
      lock = { centerX: candidate.centerX, baseY: measured.bottom, width: candidate.width,
        height: candidate.height, trackHeight: Math.max(authoredTrackHeight, measured.height + 6) };
    } else {
      // A held shot freezes the box. Between shots only tiny corrections are
      // accepted, which removes capture jitter without preventing relocation.
      const positionWeight = message.armed ? 0 : .12;
      lock.centerX += (candidate.centerX - lock.centerX) * positionWeight;
      lock.baseY += (measured.bottom - lock.baseY) * positionWeight;
      lock.width += (candidate.width - lock.width) * .10;
      lock.height = Math.max(lock.height, candidate.height);
      lock.trackHeight = Math.max(lock.trackHeight || authoredTrackHeight, authoredTrackHeight, measured.height + 6);
    }
    lockMissFrames = 0;
  } else if (++lockMissFrames > 12) lock = null;

  const rawHeight = measured?.height || 0, sourceHeight = rawHeight / scale;
  const targetSource = Math.max(1, Number(message.targetHeightSource) || 34), targetDetector = targetSource * scale;
  const now = Number(message.now) || performance.now(), elapsed = previousTime > 0 ? Math.max(.001, (now - previousTime) / 1000) : .0167;
  const instantaneous = rawHeight > previousFillHeight ? (rawHeight - previousFillHeight) / elapsed : 0;
  velocity = velocity ? velocity * .72 + instantaneous * .28 : instantaneous;
  if (!rawHeight && previousFillHeight > 0) latched = false;
  previousFillHeight = rawHeight; previousTime = now;
  // Exact single visual timing: green is telemetry, never a second hidden target.
  const targeted = !!message.armed && !latched && rawHeight > 0 && rawHeight >= targetDetector;
  if (targeted) latched = true;

  const workerMs = performance.now() - started;
  workerAverageMs = workerAverageMs ? workerAverageMs * .9 + workerMs * .1 : workerMs;
  const confidence = candidate ? clamp(candidate.score * 75 + candidate.occupancy * 25, 0, 100) : 0;
  const coast = !candidate && !!lock && lockMissFrames <= 4;
  const box = lock ? {
    left: clamp(Math.round(lock.centerX - Math.max(lock.width * 1.15, 4)), 0, width - 1),
    top: clamp(Math.round(lock.baseY - lock.trackHeight), 0, height - 1),
    width: Math.max(4, Math.round(Math.max(lock.width * 2.3, 8))),
    height: Math.max(8, Math.round(lock.trackHeight))
  } : null;
  if (box) { box.width = Math.min(box.width, width - box.left); box.height = Math.min(box.height, height - box.top); }
  const targetCoordinate = lock ? lock.baseY - targetDetector : null, currentCoordinate = measured?.top ?? null;
  self.postMessage({
    now, shotId: message.shotId || 0, W: width, H: height, stable: !!candidate || coast, targeted, box,
    innerRoi: candidate ? { left: candidate.left, top: candidate.top, width: candidate.width, height: candidate.height } : null,
    height: sourceHeight, targetHeight: targetDetector, targetHeightSource: targetSource, targetHeightSourceRaw: targetSource,
    fillPos: rawHeight > 0 ? clamp(sourceHeight / targetSource, 0, 1) : 0, velocity: velocity / scale,
    confidence, meterConfidence: confidence, greenConfidence: releaseLine == null ? 0 : 100,
    fillConfidence: confidence, velocityConfidence: rawHeight > 0 ? 100 : 0,
    currentCoordinate, targetCoordinate, predictedReleaseCoordinate: targetCoordinate, detectorArmCoordinate: null,
    greenZoneStart: releaseLine, greenZoneEnd: releaseLine, greenCenter: releaseLine == null ? null : releaseLine / height,
    greenWidth: null, greenMode: releaseLine == null ? 'NOT VISIBLE' : 'FRIEND GREEN LINE',
    greenTargetHeight: releaseLine == null || !candidate ? 0 : (candidate.baseY - releaseLine) / scale,
    greenTipSeenInTrack: releaseLine != null, greenCapHeight: null, tipGap: rawHeight > 0 ? targetDetector - rawHeight : null,
    predictedCrossMs: null, acceleration: 0, predictionDelayMs: 0, detectorReady: !!candidate,
    trackingStatus: candidate?.recovered ? 'LOCK RECOVERY' : candidate ? 'LOCKED' : coast ? 'COAST' : 'SEARCHING',
    detectorArmHeightSource: 0, timingMode: 'friend-row-height', stopPointHeightSource: targetSource,
    releaseSource: targeted ? `FRIEND ROW HEIGHT ${sourceHeight.toFixed(1)}PX >= ${targetSource.toFixed(1)}PX` :
      candidate?.recovered ? 'STABLE LOCK RECOVERY · ROW HEIGHT TRACKING' : candidate ? 'STABLE OUTER LOCK · ROW HEIGHT TRACKING' : coast ? 'STABLE BOX COASTING' : 'FRIEND METER SEARCHING',
    coordinateSpace: 'DETECTOR', meterType: 'Arrow2', fc: maskResult.colouredPixels,
    tc: releaseLine == null ? 0 : 1, qualityMode: quality.toUpperCase(), workerMs, workerAverageMs,
    dtMs: elapsed * 1000, captureFps: Number(message.captureFps) || 0, lockMissFrames
  });
};
