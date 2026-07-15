/**
 * SIEGE — keep construction. Two builders share one coordinate system:
 *  - buildKeepBodies(): live Matter bodies + behaviours for RaidScene (§2.3/§3).
 *  - buildKeepSprites(): inert static sprites for ReplayScene & KeepEditor (§4.3).
 * Keep-local layout coords are mapped to screen space via geom.toScreen.
 */
import * as Phaser from "phaser";
import type { KeepLayout, PieceKind } from "../../shared/types";
import { PIECE_HP, PORTCULLIS_CYCLE_MS } from "../../shared/constants";
import { PIECE_SHAPE, PIECE_TEX, GEM_TEX, GEM_RADIUS, pieceBounds } from "./pieces";
import { toScreen } from "./geom";
import { COLORS } from "./palette";

export const STABLE_GEM = 0;
export const PORTCULLIS_TRAVEL = 44; // px the gate slides up when open

export type PieceEntity = {
  bodyId: number;
  kind: PieceKind;
  body: MatterJS.BodyType;
  sprite: Phaser.GameObjects.Image;
  hp: number; // walls/bastions; 0 for pieces with no HP
  dynamic: boolean; // sampled for replay while awake
  alwaysSample: boolean; // portcullis (kinematic, driven manually)
  cooldownUntil: number; // flipper
  exploded: boolean; // tnt
  baseX: number; // portcullis rest position (screen)
  baseY: number;
  phase: number; // portcullis phase offset (seeded)
  crackG?: Phaser.GameObjects.Graphics; // wall damage overlay
};

export type BuiltKeep = {
  gemBody: MatterJS.BodyType;
  gemSprite: Phaser.GameObjects.Image;
  gemGlow: Phaser.GameObjects.Arc;
  pieces: PieceEntity[];
  byMatterId: Map<number, PieceEntity>;
  gemMatterId: number;
};

function makeSprite(scene: Phaser.Scene, kind: PieceKind, sx: number, sy: number, angle: number): Phaser.GameObjects.Image {
  const img = scene.add.image(sx, sy, PIECE_TEX[kind]);
  // Rich ROI crops and procedural bakes both size to PIECE_SHAPE via display size
  // so Matter body extents stay authoritative regardless of texture pixel dims.
  const b = pieceBounds(kind);
  img.setDisplaySize(b.w, b.h);
  img.setRotation(angle);
  return img;
}

/** Live bodies for a raid. Static pieces sleep; dynamic pieces are recorded. */
export function buildKeepBodies(scene: Phaser.Scene, layout: KeepLayout): BuiltKeep {
  const m = scene.matter;
  const pieces: PieceEntity[] = [];
  const byMatterId = new Map<number, PieceEntity>();

  layout.pieces.forEach((p, i) => {
    const bodyId = i + 1;
    const { x: sx, y: sy } = toScreen(p.x, p.y);
    const shape = PIECE_SHAPE[p.kind];
    let body: MatterJS.BodyType;
    let dynamic = false;
    let alwaysSample = false;

    switch (p.kind) {
      case "wall":
      case "bastion":
      case "decoy": {
        const w = shape.form === "square" ? shape.w : shape.form === "rect" ? shape.w : GEM_RADIUS * 2;
        const h = shape.form === "square" ? shape.w : shape.form === "rect" ? shape.h : GEM_RADIUS * 2;
        body = m.add.rectangle(sx, sy, w, h, {
          isStatic: true,
          angle: p.angle,
          label: p.kind,
          friction: 0.6,
          restitution: 0.1,
        });
        break;
      }
      case "bumper": {
        body = m.add.circle(sx, sy, shape.form === "circle" ? shape.r : 20, {
          isStatic: true,
          label: "bumper",
          restitution: 1.4,
        });
        break;
      }
      case "portcullis": {
        const w = shape.form === "rect" ? shape.w : 56;
        const h = shape.form === "rect" ? shape.h : 20;
        body = m.add.rectangle(sx, sy, w, h, {
          isStatic: true,
          angle: p.angle,
          label: "portcullis",
        });
        alwaysSample = true;
        break;
      }
      case "tnt": {
        const w = shape.form === "rect" ? shape.w : 26;
        const h = shape.form === "rect" ? shape.h : 32;
        body = m.add.rectangle(sx, sy, w, h, {
          angle: p.angle,
          label: "tnt",
          density: 0.02,
          friction: 0.5,
          restitution: 0.2,
        });
        dynamic = true;
        break;
      }
      case "pivot": {
        const w = shape.form === "rect" ? shape.w : 70;
        const h = shape.form === "rect" ? shape.h : 10;
        body = m.add.rectangle(sx, sy, w, h, {
          angle: p.angle,
          label: "pivot",
          density: 0.01,
          frictionAir: 0.02,
        });
        m.add.worldConstraint(body, 0, 1, { pointA: { x: sx, y: sy }, pointB: { x: 0, y: 0 } });
        dynamic = true;
        break;
      }
      case "flipper": {
        const w = shape.form === "rect" ? shape.w : 64;
        const h = shape.form === "rect" ? shape.h : 12;
        body = m.add.rectangle(sx, sy, w, h, {
          angle: p.angle,
          label: "flipper",
          density: 0.015,
          frictionAir: 0.05,
        });
        // hinge at the left end; soft return spring to rest tip on the right
        const hingeX = sx - Math.cos(p.angle) * (w / 2);
        const hingeY = sy - Math.sin(p.angle) * (w / 2);
        const tipX = sx + Math.cos(p.angle) * (w / 2);
        const tipY = sy + Math.sin(p.angle) * (w / 2);
        m.add.worldConstraint(body, 0, 1, { pointA: { x: hingeX, y: hingeY }, pointB: { x: -w / 2, y: 0 } });
        m.add.worldConstraint(body, 0, 0.03, {
          pointA: { x: tipX, y: tipY },
          pointB: { x: w / 2, y: 0 },
          damping: 0.12,
        });
        dynamic = true;
        break;
      }
    }

    const sprite = makeSprite(scene, p.kind, sx, sy, p.angle);
    const ent: PieceEntity = {
      bodyId,
      kind: p.kind,
      body,
      sprite,
      hp: PIECE_HP[p.kind] ?? 0,
      dynamic,
      alwaysSample,
      cooldownUntil: 0,
      exploded: false,
      baseX: sx,
      baseY: sy,
      phase: (layout.seed * (i + 7)) % PORTCULLIS_CYCLE_MS,
    };
    pieces.push(ent);
    byMatterId.set(body.id, ent);
  });

  // Gem — static hexagon with a glow tell (spec §2.3/§3.2)
  const g = toScreen(layout.gem.x, layout.gem.y);
  const gemBody = m.add.polygon(g.x, g.y, 6, GEM_RADIUS, { isStatic: true, label: "gem" });
  const gemGlow = scene.add.circle(g.x, g.y, GEM_RADIUS + 7, COLORS.gemGlow, 0.22);
  const gemSprite = scene.add.image(g.x, g.y, GEM_TEX);
  const gemDim = GEM_RADIUS * 2 + 16;
  gemSprite.setDisplaySize(gemDim, gemDim);

  return { gemBody, gemSprite, gemGlow, pieces, byMatterId, gemMatterId: gemBody.id };
}

/** Drive the kinematic portcullis from its seeded phase (spec §3.3). */
export function updatePortcullis(built: BuiltKeep, tMs: number): void {
  const m = (built.gemSprite.scene as Phaser.Scene).matter;
  for (const e of built.pieces) {
    if (e.kind !== "portcullis") continue;
    const phase = ((tMs + e.phase) % PORTCULLIS_CYCLE_MS) / PORTCULLIS_CYCLE_MS;
    const open = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2); // 0 closed → 1 open
    const y = e.baseY - open * PORTCULLIS_TRAVEL;
    m.body.setPosition(e.body, { x: e.baseX, y }, false);
    e.sprite.setPosition(e.baseX, y);
  }
}

/** Sync every piece sprite to its body (call each frame during a raid). */
export function syncKeepSprites(built: BuiltKeep): void {
  for (const e of built.pieces) {
    if (e.kind === "portcullis") continue; // driven by updatePortcullis
    e.sprite.setPosition(e.body.position.x, e.body.position.y);
    e.sprite.setRotation(e.body.angle);
  }
}

// ---------- inert build for ReplayScene / KeepEditor preview ----------

export type StaticPiece = { bodyId: number; kind: PieceKind; sprite: Phaser.GameObjects.Image };
export type StaticKeep = {
  gemSprite: Phaser.GameObjects.Image;
  gemGlow: Phaser.GameObjects.Arc;
  pieces: StaticPiece[];
  byId: Map<number, Phaser.GameObjects.Image>;
};

/** Physics-off sprites keyed by the SAME stable body ids as the live build,
 * so replay samples map straight onto them (spec §4.3). */
export function buildKeepSprites(scene: Phaser.Scene, layout: KeepLayout): StaticKeep {
  const pieces: StaticPiece[] = [];
  const byId = new Map<number, Phaser.GameObjects.Image>();
  layout.pieces.forEach((p, i) => {
    const bodyId = i + 1;
    const { x: sx, y: sy } = toScreen(p.x, p.y);
    const sprite = makeSprite(scene, p.kind, sx, sy, p.angle);
    pieces.push({ bodyId, kind: p.kind, sprite });
    byId.set(bodyId, sprite);
  });
  const g = toScreen(layout.gem.x, layout.gem.y);
  const gemGlow = scene.add.circle(g.x, g.y, GEM_RADIUS + 7, COLORS.gemGlow, 0.22);
  const gemSprite = scene.add.image(g.x, g.y, GEM_TEX);
  const gemDim = GEM_RADIUS * 2 + 16;
  gemSprite.setDisplaySize(gemDim, gemDim);
  return { gemSprite, gemGlow, pieces, byId };
}
