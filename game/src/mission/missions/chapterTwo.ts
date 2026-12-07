/**
 * Story missions that follow MIDNIGHT ESCAPE (GDD §9.3, chapter 2 "Heat Signature" and the
 * lead-in to chapter 3), all set in Harrow Point:
 *   2. HEAT SIGNATURE  – meet Odessa at the Night Market, Hale raids it, deliver to Crane Tower
 *   3. SAINTS' TOLL    – race Rook Navarro of the Hollow Saints around the district
 *   4. STATIC ON THE LINE – burn the ledger's tracker at five relay points with the police on you
 */
import type { MissionDef } from '../MissionTypes';
import { MISSION_REWARDS } from '../../../shared/economy';
import { roadCoord, HALF_SPAN, GRID } from '../../world/CityLayout';
import type { V3 } from '../../../shared/math';

const MARA = 'Mara Quell';
const RIO = 'Rio Vance';
const HALE = 'Capt. Dorne Hale';
const TAMSIN = 'Tamsin Holt';
const ODESSA = 'Odessa Crane';
const ROOK = 'Rook Navarro';
const STATIC = '"Static"';

/** Intersection (i, j) of the road grid. */
const X = (i: number, j: number): V3 => ({ x: roadCoord(i), y: 0, z: roadCoord(j) });

export const HEAT_SIGNATURE: MissionDef = {
  id: 'heat_signature',
  name: 'Heat Signature',
  chapter: 'Chapter 2 · Job 1',
  tagline: 'Odessa Crane wants a look at the ledger. So does every cop in the city.',
  timeLimitSeconds: 720,
  reward: MISSION_REWARDS.heat_signature,
  failOnVehicleDestroyed: true,
  failOnBusted: true,
  outroText: 'Odessa has the first half of the ledger. Rio still has no idea whose side she is on.',
  stages: [
    {
      id: 'briefing',
      onStart: [
        { type: 'clearNpcs' },
        { type: 'spawnNpc', npc: 'tamsin', at: 'cellarCar', offset: { x: -2.2, y: 0, z: 2.5 }, gesture: 'talk' },
      ],
      objective: {
        type: 'cutscene',
        shot: 'cellar_briefing',
        lines: [
          { speaker: MARA, text: 'First lock on the ledger is open. Shipping routes, payments… and a name: Project Nightglass.', duration: 4.6 },
          { speaker: TAMSIN, text: "Nightglass. That's Hale's tactical unit. You're carrying a bomb, Rio.", duration: 3.8 },
          { speaker: MARA, text: 'Odessa Crane wants to see it before she helps us. Her runner waits at the Night Market.', duration: 4.4 },
          { speaker: RIO, text: 'Quiet drive. No heat. Got it.', duration: 2.4 },
        ],
      },
    },
    {
      id: 'get_to_car',
      checkpoint: { player: 'cellarSpawn', car: 'cellarCar', inVehicle: false, heat: 0 },
      objective: { type: 'enterVehicle', text: 'Get in the Nightshade R' },
    },
    {
      id: 'drive_to_market',
      onStart: [
        { type: 'clearNpcs' },
        { type: 'spawnNpc', npc: 'odessa', at: 'nightMarket', offset: { x: 6, y: 0, z: 2 }, gesture: 'phone' },
      ],
      objective: {
        type: 'reach', text: 'Drive to the Night Market', target: 'nightMarket', radius: 8, inVehicle: true, holdSeconds: 1.5,
        requireNoHeat: true, blockedText: "Odessa won't meet with cops on your tail. Lose them.",
      },
    },
    {
      id: 'market_meet',
      objective: {
        type: 'cutscene',
        shot: 'market_meet',
        lines: [
          { speaker: ODESSA, text: 'So you are the driver who walked out of Pier 9. Mara undersold you.', duration: 3.8 },
          { speaker: RIO, text: 'Half the ledger. You get the rest when you tell us who sold the pier.', duration: 3.8 },
          { speaker: ODESSA, text: 'Fair. Bring it to my tower and we talk properly—', duration: 3.0 },
        ],
      },
    },
    {
      id: 'raid_reveal',
      objective: {
        type: 'cutscene',
        shot: 'market_raid',
        lines: [
          { speaker: HALE, text: 'Tactical units, Night Market. Nobody leaves. Find the Nightshade.', duration: 3.6 },
          { speaker: ODESSA, text: 'You brought Hale to my market? Go! Lose them, then come to the tower.', duration: 3.6 },
        ],
      },
    },
    {
      id: 'escape_raid',
      checkpoint: { player: 'marketCar', car: 'marketCar', inVehicle: true, heat: 2 },
      onStart: [
        { type: 'clearNpcs' },
        { type: 'setHeat', level: 2 },
        { type: 'spawnAmbush', units: 2, near: 'nightMarket' },
        { type: 'roadblocks', enabled: true },
      ],
      objective: { type: 'loseHeat', text: 'Escape the raid' },
      onComplete: [
        { type: 'roadblocks', enabled: false },
        { type: 'dialogue', lines: [{ speaker: MARA, text: "You're clear. Crane Tower, south entrance. Odessa is waiting.", duration: 3.6 }] },
      ],
    },
    {
      id: 'deliver_tower',
      onStart: [{ type: 'spawnNpc', npc: 'odessa', at: 'craneTower', offset: { x: -3, y: 0, z: -6 }, gesture: 'lookAround' }],
      objective: {
        type: 'reach', text: 'Deliver the ledger half to Crane Tower', target: 'craneTower', radius: 9, inVehicle: true, holdSeconds: 1.5,
        requireNoHeat: true, blockedText: 'Not with the police watching. Lose them first.',
      },
    },
    {
      id: 'outro',
      objective: {
        type: 'cutscene',
        shot: 'tower_arrival',
        lines: [
          { speaker: ODESSA, text: 'Nightglass. Hale and Draven Logistics, using street crews as disposable mules.', duration: 4.2 },
          { speaker: ODESSA, text: 'The second key is across Ironmouth. Saints territory. They will not let you through.', duration: 4.2 },
          { speaker: RIO, text: 'Then I ask nicely.', duration: 2.2 },
        ],
      },
      onComplete: [{ type: 'clearNpcs' }],
    },
  ],
};

/** Race route: dock yard → east avenue north → across the centre → west side → back to the docks. */
export const SAINTS_RACE_ROUTE: V3[] = [
  X(5, GRID),
  X(5, 4),
  X(3, 4),
  X(3, 1),
  X(1, 1),
  X(1, 5),
  X(4, 5),
  X(4, GRID),
  { x: roadCoord(GRID) - 40, y: 0, z: HALF_SPAN + 34 },
];

export const SAINTS_TOLL: MissionDef = {
  id: 'saints_toll',
  name: "Saints' Toll",
  chapter: 'Chapter 2 · Job 2',
  tagline: 'The Hollow Saints own Ironmouth. The toll is one race against Rook Navarro.',
  timeLimitSeconds: 600,
  reward: MISSION_REWARDS.saints_toll,
  failOnVehicleDestroyed: true,
  failOnBusted: true,
  outroText: 'Rook keeps his word: the Hollow Saints will let Rio cross Ironmouth.',
  stages: [
    {
      id: 'briefing',
      onStart: [
        { type: 'clearNpcs' },
        { type: 'spawnNpc', npc: 'tamsin', at: 'cellarCar', offset: { x: -2.2, y: 0, z: 2.5 }, gesture: 'talk' },
      ],
      objective: {
        type: 'cutscene',
        shot: 'cellar_briefing',
        lines: [
          { speaker: MARA, text: 'The second key is past Ironmouth, and the Hollow Saints run every road through it.', duration: 4.2 },
          { speaker: TAMSIN, text: 'Rook Navarro. Drifts like a ghost, talks like a priest. He will want a race.', duration: 4.0 },
          { speaker: RIO, text: 'Then he gets one.', duration: 2.0 },
        ],
      },
    },
    {
      id: 'get_to_car',
      checkpoint: { player: 'cellarSpawn', car: 'cellarCar', inVehicle: false, heat: 0 },
      objective: { type: 'enterVehicle', text: 'Get in the Nightshade R' },
    },
    {
      id: 'drive_to_yard',
      onStart: [
        { type: 'clearNpcs' },
        { type: 'spawnNpc', npc: 'rook', at: 'saintsYard', offset: { x: 4, y: 0, z: 3 }, gesture: 'lookAround' },
        { type: 'spawnRival', at: 'saintsYard', faceToward: { x: roadCoord(GRID) - 38, y: 0, z: HALF_SPAN } },
      ],
      objective: {
        type: 'reach', text: "Meet the Hollow Saints at their dock yard", target: 'saintsYard', radius: 12, inVehicle: true, holdSeconds: 1,
        requireNoHeat: true, blockedText: 'The Saints will not race a car with cops on it.',
      },
    },
    {
      id: 'saints_meet',
      objective: {
        type: 'cutscene',
        shot: 'saints_yard',
        lines: [
          { speaker: ROOK, text: 'The Pier 9 ghost. Everybody in Ironmouth heard the sirens.', duration: 3.6 },
          { speaker: ROOK, text: 'You want our roads, you earn them. One lap of the district, every checkpoint, back here.', duration: 4.4 },
          { speaker: ROOK, text: 'Beat me and the Saints owe you passage. Lose and you walk home.', duration: 3.6 },
        ],
      },
    },
    {
      id: 'race',
      checkpoint: { player: 'yardCar', car: 'yardCar', inVehicle: true, heat: 0 },
      onStart: [
        { type: 'clearNpcs' },
        { type: 'placeCar', at: 'yardCar' },
        { type: 'spawnRival', at: 'yardCar', faceToward: { x: roadCoord(GRID) - 44, y: 0, z: HALF_SPAN } },
        { type: 'notify', text: 'Race! Beat Rook through every checkpoint' },
      ],
      objective: { type: 'race', text: 'Beat Rook Navarro', checkpoints: SAINTS_RACE_ROUTE, radius: 13, opponent: true },
      onComplete: [{ type: 'spawnNpc', npc: 'rook', at: 'saintsYard', offset: { x: 3, y: 0, z: 4 }, gesture: 'talk' }],
    },
    {
      id: 'outro',
      objective: {
        type: 'cutscene',
        shot: 'race_finish',
        lines: [
          { speaker: ROOK, text: 'Clean lines. No dirty hits. Whoever taught you drove the old way.', duration: 4.0 },
          { speaker: ROOK, text: 'The Saints honour a debt. Ironmouth is open to you, Rio Vance.', duration: 3.8 },
        ],
      },
      onComplete: [{ type: 'removeRival' }, { type: 'clearNpcs' }],
    },
  ],
};

/** Relay points for the trace-burn run (start just outside The Cellar). */
export const STATIC_RELAYS: V3[] = [X(1, 3), X(4, 3), X(4, 1), X(6, 1), X(6, 5), X(3, 5)];

export const STATIC_LINE: MissionDef = {
  id: 'static_line',
  name: 'Static on the Line',
  chapter: 'Chapter 2 · Job 3',
  tagline: 'Someone is tracing the ledger. Burn the trace before it finds The Cellar.',
  timeLimitSeconds: 720,
  reward: MISSION_REWARDS.static_line,
  failOnVehicleDestroyed: true,
  failOnBusted: true,
  outroText: 'The trace is burned and Static is out there, watching. Chapter 3, Saltline, comes in the next build.',
  stages: [
    {
      id: 'briefing',
      onStart: [
        { type: 'clearNpcs' },
        { type: 'spawnNpc', npc: 'tamsin', at: 'cellarCar', offset: { x: -2.2, y: 0, z: 2.5 }, gesture: 'phone' },
      ],
      objective: {
        type: 'cutscene',
        shot: 'cellar_briefing',
        lines: [
          { speaker: TAMSIN, text: "The case has a tracker in the lining. Somebody is pinging it. Hard.", duration: 3.6 },
          { speaker: MARA, text: 'It hops through six street relays. Hit them in order and the trace burns out.', duration: 4.0 },
          { speaker: MARA, text: 'Hale is listening to the same signal. You will have company. Two and a half minutes.', duration: 4.2 },
        ],
      },
    },
    {
      id: 'get_to_car',
      checkpoint: { player: 'cellarSpawn', car: 'cellarCar', inVehicle: false, heat: 0 },
      onStart: [{ type: 'clearNpcs' }],
      objective: { type: 'enterVehicle', text: 'Get in the Nightshade R' },
    },
    {
      id: 'relay_run',
      checkpoint: { player: 'cellarCar', car: 'cellarCar', inVehicle: true, heat: 0 },
      onStart: [
        { type: 'setHeat', level: 1 },
        { type: 'dialogue', lines: [{ speaker: MARA, text: 'Trace is live. Go, go, go!', duration: 2.4 }] },
      ],
      objective: { type: 'race', text: 'Burn the relays', checkpoints: STATIC_RELAYS, radius: 12, opponent: false, timeLimitSeconds: 150 },
      onComplete: [
        { type: 'collectItem', item: 'trace_burned' },
        { type: 'dialogue', lines: [{ speaker: MARA, text: 'Trace is dead. Now shake whoever is still on you and come home.', duration: 3.6 }] },
      ],
    },
    {
      id: 'shake_police',
      onStart: [{ type: 'roadblocks', enabled: true }],
      objective: { type: 'loseHeat', text: 'Lose the police' },
      onComplete: [{ type: 'roadblocks', enabled: false }],
    },
    {
      id: 'home_clean',
      objective: {
        type: 'reach', text: 'Return to The Cellar garage', target: 'cellarGarage', radius: 8, inVehicle: true,
        holdSeconds: 1, requireNoHeat: true, blockedText: 'Lose the cops first. Do not lead them home.',
      },
    },
    {
      id: 'outro',
      objective: {
        type: 'cutscene',
        shot: 'static_call',
        lines: [
          { speaker: STATIC, text: 'Nice driving, kid. You still brake a car-length late, like he taught you.', duration: 4.2 },
          { speaker: MARA, text: 'That came in on the burned line. Rio… who was that?', duration: 3.4 },
          { speaker: RIO, text: 'Someone who is supposed to be dead.', duration: 2.8 },
        ],
      },
    },
  ],
};
