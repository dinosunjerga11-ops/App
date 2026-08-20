// One pass over a page's operator list, collecting the two things the text
// layer cannot tell us: where the embedded images sit, and where the page draws
// hairline rules (which is how ruled tables announce themselves).

import { mul } from "./textlayer.js";

const OPS = {
  save: 10, restore: 11, transform: 12,
  paintFormXObjectBegin: 74,
  paintImageMaskXObject: 83,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
  paintImageXObjectRepeat: 88,
  constructPath: 91,
  stroke: 20, closeStroke: 21, fill: 22, eoFill: 23,
  fillStroke: 24, eoFillStroke: 25,
};

const PAINT_OPS = new Set([
  OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat, OPS.constructPath, 62 /* shadingFill */,
]);

// Anything thinner than this (in points) is a rule, not a filled shape.
const RULE_THICKNESS = 2.5;
const RULE_MIN_LENGTH = 12;

/**
 * @param {object} opList  result of page.getOperatorList()
 * @param {number[]} viewportTransform
 * @returns {{images: object[], rulesH: object[], rulesV: object[], hasDrawnContent: boolean}}
 */
export function scanOperators(opList, viewportTransform) {
  const { fnArray, argsArray } = opList;
  let ctm = [...viewportTransform];
  const stack = [];
  const images = [];
  const rulesH = [];
  const rulesV = [];
  let hasDrawnContent = false;

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];
    if (PAINT_OPS.has(fn)) hasDrawnContent = true;

    switch (fn) {
      case OPS.save:
        stack.push([...ctm]);
        break;
      case OPS.restore:
        if (stack.length) ctm = stack.pop();
        break;
      case OPS.transform:
        ctm = mul(ctm, toMatrix(args));
        break;
      case OPS.paintFormXObjectBegin:
        stack.push([...ctm]);
        if (args?.[0]) ctm = mul(ctm, toMatrix(args[0]));
        break;
      case OPS.paintImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintInlineImageXObject: {
        const rect = unitSquare(ctm);
        const inline = fn !== OPS.paintImageXObject;
        images.push({
          objId: inline ? null : args[0],
          inlineData: inline ? args[0] : null,
          isMask: fn === OPS.paintImageMaskXObject,
          ...rect,
        });
        break;
      }
      case OPS.constructPath: {
        const rule = pathAsRule(args, ctm);
        if (rule) (rule.horizontal ? rulesH : rulesV).push(rule);
        break;
      }
      default:
        break;
    }
  }
  return { images, rulesH, rulesV, hasDrawnContent };
}

function toMatrix(args) {
  if (args && args.length === 6) return Array.from(args);
  if (args && args[0] && args[0].length === 6) return Array.from(args[0]);
  return [1, 0, 0, 1, 0, 0];
}

/** Map the image's unit square through the CTM to a device-space rectangle. */
function unitSquare(ctm) {
  const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [
    ctm[0] * x + ctm[2] * y + ctm[4],
    ctm[1] * x + ctm[3] * y + ctm[5],
  ]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return {
    x0: Math.min(...xs), x1: Math.max(...xs),
    top: Math.min(...ys), bottom: Math.max(...ys),
  };
}

// pdf.js hands paths over as [op, [pathData], minMax]; a rule is any path whose
// bounding box is hairline-thin in one direction and long in the other.
function pathAsRule(args, ctm) {
  const minMax = args?.[2];
  if (!minMax || minMax.length !== 4) return null;
  const [minX, minY, maxX, maxY] = minMax;
  if (!Number.isFinite(minX) || !Number.isFinite(maxY)) return null;

  const corners = [[minX, minY], [maxX, minY], [minX, maxY], [maxX, maxY]].map(
    ([x, y]) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]],
  );
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const box = {
    x0: Math.min(...xs), x1: Math.max(...xs),
    top: Math.min(...ys), bottom: Math.max(...ys),
  };
  const w = box.x1 - box.x0;
  const h = box.bottom - box.top;

  if (h <= RULE_THICKNESS && w >= RULE_MIN_LENGTH) return { ...box, horizontal: true };
  if (w <= RULE_THICKNESS && h >= RULE_MIN_LENGTH) return { ...box, horizontal: false };
  return null;
}
