// Where the mascot and its speech bubble sit on the 1920x1080 stage. Shared by the output page and the panel's
// position editor, so what the operator drags is exactly what goes on air.
//   P = clip profile {w, h, box:{x1,x2,y1,y2}, runsFrom, head}
//   o = {corner: 'br'|'bl'|'tr'|'tl', size, offX, offY, bubbleSide: 'auto'|'left'|'right'}
// corner = anchor + the screen edge the character runs in from; offX/offY (px) move it anywhere from there.
export const MARGIN = 48;
export const STAGE = { w: 1920, h: 1080 };

export function mascotLayout(P, o) {
  const k = Number(o.size) || 0.9, c = P.box, corner = o.corner || 'br';
  const right = corner[1] === 'r', bottom = corner[0] === 'b';
  const flip = P.runsFrom === 'none' ? !right : (P.runsFrom === 'right') !== right; // run in from the screen edge nearest the corner
  const cx1 = flip ? P.w - c.x2 : c.x1, cx2 = flip ? P.w - c.x1 : c.x2;
  const offX = Number(o.offX) || 0, offY = Number(o.offY) || 0;
  // corner position: character MARGIN from the edges, the empty part of the clip goes past the screen edge
  const left = (right ? STAGE.w - MARGIN - cx2 * k : MARGIN - cx1 * k) + offX;
  const top = (bottom ? STAGE.h - MARGIN - c.y2 * k : MARGIN - c.y1 * k) + offY;
  const g = { left, top, W: P.w * k, H: P.h * k, flip, right, bottom,
    charL: left + cx1 * k, charR: left + cx2 * k, charT: top + c.y1 * k, charB: top + c.y2 * k, charH: (c.y2 - c.y1) * k };
  // speech bubble goes on the side with more room (towards the screen centre) unless forced
  const side = o.bubbleSide === 'left' || o.bubbleSide === 'right' ? o.bubbleSide : ((g.charL + g.charR) / 2 > STAGE.w / 2 ? 'left' : 'right');
  g.bubbleLeft = side === 'left';
  g.tailY = g.charT + g.charH * (P.head ?? 0.24);
  // how far the clip's entry edge is from the screen edge (offsets can pull it on screen): the output slides it in from there
  // (after flipping, the character always enters from the clip edge on the corner's side)
  const clipEntryX = right ? left + g.W : left;
  g.entryGap = P.runsFrom === 'none' ? 0 : right ? Math.max(0, STAGE.w - clipEntryX) : Math.max(0, clipEntryX);
  return g;
}

// bubble box (bw x bh px) next to the character, kept inside the safe area
export function bubbleSpot(g, bw, bh) {
  let x = g.bubbleLeft ? g.charL - 34 - bw : g.charR + 34;
  x = Math.max(MARGIN, Math.min(STAGE.w - MARGIN - bw, x));
  const y = Math.max(MARGIN, Math.min(STAGE.h - MARGIN - bh, g.tailY - bh * 0.5));
  return { x, y, tailRight: g.bubbleLeft };
}
