/**
 * MIDNIGHT ESCAPE – vertical slice mission (GDD §15).
 * Stages: intro -> get to car -> drive to Pier 9 -> pickup -> ambush/escape -> home clean -> outro.
 */
import type { MissionDef } from '../MissionTypes';
import { MISSION_REWARDS } from '../../../shared/economy';

const MARA = 'Mara Quell';
const RIO = 'Rio Vance';
const HALE = 'Capt. Dorne Hale';
const TAMSIN = 'Tamsin Holt';

export const MIDNIGHT_ESCAPE: MissionDef = {
  id: 'midnight_escape',
  name: 'Midnight Escape',
  tagline: 'One pickup. One case. Every cop in Harrow Point.',
  timeLimitSeconds: 600,
  reward: MISSION_REWARDS.midnight_escape,
  failOnVehicleDestroyed: true,
  failOnBusted: true,
  chapter: 'Chapter 1 · Job 1',
  outroText: 'The ledger case is safe in The Cellar. Someone sold you out, and the ledger knows who.',
  stages: [
    {
      id: 'intro',
      objective: {
        type: 'cutscene',
        shot: 'district_flyover',
        lines: [
          { speaker: MARA, text: 'Rio. You awake? Good. Harrow Point never sleeps, so neither do we.', duration: 4.2 },
          { speaker: MARA, text: "There's a ledger case waiting at Pier 9. Small, sealed, worth more than this whole block.", duration: 4.6 },
          { speaker: RIO, text: 'Who dropped it?', duration: 2.0 },
          { speaker: MARA, text: 'Someone who owes me. In and out, no heroics. The Nightshade is gassed up in the yard.', duration: 4.6 },
        ],
      },
    },
    {
      id: 'get_to_car',
      checkpoint: { player: 'cellarSpawn', car: 'cellarCar', inVehicle: false, heat: 0 },
      objective: { type: 'enterVehicle', text: 'Get in the Nightshade R' },
    },
    {
      id: 'drive_to_docks',
      onStart: [
        { type: 'dialogue', lines: [{ speaker: MARA, text: 'Pier 9, Ironmouth docks. Keep it under the radar until you have the case.', duration: 4 }] },
      ],
      objective: { type: 'reach', text: 'Drive to Pier 9', target: 'pier9', radius: 9, inVehicle: true, holdSeconds: 2 },
      onComplete: [{ type: 'collectItem', item: 'ledger_case' }],
    },
    {
      id: 'setup_reveal',
      objective: {
        type: 'cutscene',
        shot: 'ambush_reveal',
        lines: [
          { speaker: RIO, text: "Got it. Wait… why is the crane cab lit?", duration: 2.8 },
          { speaker: HALE, text: 'All units, Pier 9. The Nightshade. Box it in.', duration: 3.2 },
          { speaker: MARA, text: "It's a setup. Drive, Rio. Don't bring them home.", duration: 3.2 },
        ],
      },
    },
    {
      id: 'escape',
      checkpoint: { player: 'pier9Car', car: 'pier9Car', inVehicle: true, heat: 3 },
      onStart: [
        { type: 'setHeat', level: 3 },
        { type: 'spawnAmbush', units: 3, near: 'pier9' },
        { type: 'roadblocks', enabled: true },
      ],
      objective: { type: 'loseHeat', text: 'Lose the police' },
      onComplete: [
        { type: 'roadblocks', enabled: false },
        { type: 'dialogue', lines: [{ speaker: MARA, text: "Scanner's gone quiet. Bring it home to the Cellar. Clean.", duration: 3.6 }] },
      ],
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
        shot: 'garage_close',
        lines: [
          { speaker: TAMSIN, text: "Not a scratch on the case. Can't say the same for my paint job.", duration: 3.6 },
          { speaker: MARA, text: "Hale knew the pier and the hour. Somebody sold us out.", duration: 3.6 },
          { speaker: RIO, text: 'Then the ledger tells us who. Open it.', duration: 3.0 },
        ],
      },
    },
  ],
};
