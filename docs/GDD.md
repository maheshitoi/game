# PROJECT OVERDRIVE — Game Design Document

Version 0.1 (2026-12-04) · Status: living document · Owner: Game Director
Related: [ARCHITECTURE.md](ARCHITECTURE.md), [ROADMAP.md](ROADMAP.md), [ASSET_PLAN.md](ASSET_PLAN.md), [API.md](API.md)

---

## 1. Vision

An original open-world action-racing game about a night-shift getaway driver trying to make one last run and get out. Driving is the main verb. Every other system (on-foot play, police, story, economy, multiplayer) exists to give driving stakes, places to go and reasons to come back.

**One-line pitch:** *Drive like the city is chasing you, because it is.*

### 1.1 Pillars

| # | Pillar | What it means in practice | Test |
|---|---|---|---|
| 1 | **Driving feels great in 10 seconds** | Responsive, readable, tunable handling. Drifting is skillful but not punishing. | A new player drifts a corner on purpose within their first minute. |
| 2 | **A living city at night** | Traffic, pedestrians, police and events go on whether or not the player is on a mission. | Driving with no objective for 5 minutes produces at least one unscripted story moment. |
| 3 | **Pressure creates stories** | Police heat, damage and time limits push players into improvising. | Two playthroughs of the same mission play out differently. |
| 4 | **Progress you can feel** | Every reward changes how the car drives, where the player can go or what the story offers. | No reward is cash with nothing to spend it on. |
| 5 | **Original IP, end to end** | Fictional world, brands, characters and music. | Legal review finds no third-party IP. |

### 1.2 Audience and platforms

- Core: players aged 16+ who play racing or action games. Secondary: social and multiplayer racers.
- Platforms: Windows PC (keyboard and mouse, controller), Android and iOS (touch, controller). Visual fidelity scales by platform tier; see ARCHITECTURE §6.
- Rating target: PEGI 16 / ESRB T. Violence is stylized and mostly vehicular. No drug use is shown. Illegal street racing exists only inside the fiction.

---

## 2. The World: The Meridian Coast

An original fictional coastal region of about 48 km² at full production scope. The central city is **Halcyon City**.

| Area | Identity | Driving character | Key locations | Slice? |
|---|---|---|---|---|
| **Halcyon Downtown** (metropolitan city) | Glass towers, neon, elevated rail, tight grid | Tight 90° corners, alleys, heavy traffic, short sightlines | **Harrow Point** (night-time district on the port edge), safehouse "The Cellar", Crane Tower, Night Market | **Yes**: Harrow Point |
| **Saltline Highway** (coastal highway) | Cliffside 6-lane highway, tunnels, bridges | Top-speed runs, long sweepers, traffic weaving | Gullwing Bridge, Lighthouse Overlook | No |
| **Ashridge Pass** (mountain roads) | Switchbacks, forest, ski village | Technical drifting, elevation, hairpins | Summit Observatory, Old Toll Station | No |
| **Ironmouth Port** (industrial port) | Container stacks, cranes, rail yards | Ramps, narrow container lanes, heists | Pier 9 Warehouse, Drydock | **Yes**: dock edge only |
| **Redglass Flats** (desert outskirts) | Salt flats, canyons, abandoned motels | Off-road, jumps, drag strips | Dry Lake Strip, Motel Oasis | No |
| **Northfield** (airport and suburbs) | Airport, cul-de-sacs, malls | Mixed speeds, runway events, quiet stealth areas | Northfield Airfield, Hangar 3 | No |

**World rules**

- Day/night cycle: 48 real minutes = 24 game hours by default. The story pins some missions to night.
- Weather: clear, overcast, rain, storm, fog (coast and mountains), dust (desert). Rain lowers tire grip by 15–25% depending on the tire compound.
- World events, spawned every 3–6 minutes near the player: street race invites, police chases between NPCs, car meets, accidents, armored-truck runs, rival crew ambushes.
- Collectibles: 60 "Ghost Plates" (hidden license plates), 30 scenic viewpoints, 20 rare-car barn finds.
- Enterable interiors: safehouses, garages, the Night Market, police HQ (story only), Pier 9 Warehouse, Hangar 3.

---

## 3. Core Loops

| Loop | Length | Flow |
|---|---|---|
| **Moment-to-moment** | 5–30 s | Read the road → steer, brake, drift, boost → near-miss or clean line → nitro refill and style points → next corner |
| **Session** | 20–40 min | Leave a safehouse → pick an activity (mission, race, event, free roam) → gain heat and risk → escape or finish → bank rewards at a safehouse → upgrade or customize |
| **Long-term** | Weeks | Story chapters unlock regions → reputation unlocks crews, events and parts → collect and tune a garage → multiplayer ranks and seasons |

**Banking rule:** cash and reputation earned in free roam are *pending* until the player reaches a safehouse. Getting busted loses 25% of pending cash. Losing them makes pursuits matter without wiping progress. Mission rewards are paid on completion and are never at risk.

---

## 4. Character Systems

**Protagonist** (story-fixed: Rio Vance; see §9). Appearance is customizable: hair, outfits, accessories.

| System | Spec |
|---|---|
| Locomotion | Walk 1.6 m/s, run 5.5 m/s, sprint 7.5 m/s (uses stamina), jump 1.2 m height |
| Traversal | Vault (≤1.2 m), mantle and climb (≤2.4 m), ledge shimmy, roof-to-roof jumps (production) |
| Health | 100 HP. Regenerates to 40 after 6 s without damage. Medkits at safehouses. |
| Stamina | 100. Sprinting drains 12/s and recovers 20/s. Running empty slows the player to a jog for 2 s. |
| Interaction | Context prompt within 2.5 m: enter or exit vehicle, doors, pickups, talk |
| Vehicle entry/exit | 1.2 s animated enter and 0.8 s exit. Exiting at more than 15 km/h becomes a bail-out roll that costs 10 HP. |
| Combat (production) | Melee (light, heavy, dodge), takedowns from stealth. No firearms for the player in the slice. Production allows limited sidearms only in heist chapters. |
| Stealth (production) | Police and guard vision cones, noise radius, crouch, hiding in vehicles |
| Progression | 3 skill tracks (Driver, Runner, Fixer), 1 point per level, 10 nodes per track |
| Clothing and equipment | Cosmetic outfits. Gear: lockpick kit, scanner jammer (reduces police detection), first-aid kit. |

---

## 5. Vehicles

### 5.1 Classes and handling philosophy

Handling is **arcade-sim**: real suspension, weight transfer and slip-angle tire curves, with assists (stability, drift assist, counter-steer help) that can be tuned per class and per player setting.

| Class | Example (fictional) | Top speed | 0–100 km/h | Feel |
|---|---|---|---|---|
| Sports | Tanaka-Rho Kaze S | 250 km/h | 4.8 s | Balanced, easy to drift, forgiving |
| Supercar | **Aurex Nightshade R** (slice car) | 320 km/h | 3.1 s | Huge grip, sharp turn-in, punishes lift-off oversteer |
| Muscle / GT | Kessler-Haupt Rennhaus 8 | 290 km/h | 3.9 s | Heavy, power-oversteer, long smoky drifts |
| SUV | Ridgeback Sentinel | 210 km/h | 6.2 s | Body roll, rams well, stable |
| Off-road | Ridgeback Dune Fang | 180 km/h | 5.5 s | Long suspension travel, loose surfaces |
| Motorcycle | Tanaka-Rho Hayate 1000 | 300 km/h | 2.9 s | Lean steering, fragile, fastest through traffic |

### 5.2 Driving mechanics

| Mechanic | Rule |
|---|---|
| Acceleration | Engine torque curve × gear ratio × final drive, with a launch-control window |
| Braking | Front-biased brakes. ABS assist is optional. Handbrake locks the rear axle for drift initiation. |
| Steering | Speed-sensitive steering lock, plus counter-steer assist (0–100%) |
| Drifting | Slip angle > 12° scores as a drift. The drift multiplier grows with angle × speed × time. Drifting fills nitro. |
| Nitro | 3 s per full bar, +30% torque. Refilled by drifts, near-misses, airtime and slipstream. |
| Gears | Automatic by default. Manual is optional. A perfect shift gives a small boost. |
| Suspension | Spring and damper per wheel. Raycast wheels. Tunable ride height, stiffness and damping. |
| Tire grip | Slip-angle lateral curve (peak about 8–10°, falloff after). The surface multiplies grip: asphalt 1.0, wet 0.8, dirt 0.65, sand 0.5. |
| Damage | Vehicle HP 0–100 from impact impulse. Below 50: smoke and −10% power. Below 20: fire, steering pull, −30% power. At 0: disabled, explodes after 5 s. |
| Collision | Physical impulses. The bigger vehicle wins. Traffic and police cars have physics proxies. |
| Recovery | Auto-reset after being upside down for 3 s, or on demand with a 5 s cooldown, back to the last valid road position |

### 5.3 Customization

| Category | Options | Effect |
|---|---|---|
| Engine | Stage 1–3 | +6% / +12% / +20% power |
| Turbo | Street / Sport / Race | +torque, adds spool lag |
| Brakes | Sport / Race / Carbon-ceramic | Shorter stopping, fade resistance |
| Suspension | Sport / Coilover / Rally | Ride height and stiffness, tunable |
| Tires | Street / Sport / Semi-slick / Drift / Off-road | Grip curve shape per surface |
| Paint | Gloss, matte, metallic, pearl, chrome, livery editor | Cosmetic |
| Wheels | 40 rim designs, sizes, camber | Camber adds cosmetic and small grip trade-offs |
| Body kits | 2–3 per car (front, side, rear, spoiler) | Spoiler adds downforce |
| Tuning | Gear ratios, brake bias, differential lock, downforce, tire pressure | Sliders with live preview |

**Performance Index (PI) 100–999** gates events, so players can't simply bring the fastest car everywhere.

---

## 6. Police Heat System

| Heat | Trigger examples | Response | Tactics | Escape radius |
|---|---|---|---|---|
| 0 | – | Normal patrols | – | – |
| 1 | Speeding past a patrol, minor collision | 1–2 patrol cars | Follow, siren, ask the player to stop | 250 m |
| 2 | Hit-and-run, evading at heat 1 | 3–4 cars | Ramming, boxing in | 350 m |
| 3 | Damaging police, mission ambush | 5–6 cars and **roadblocks** | Roadblocks at intersections ahead, PIT maneuvers | 450 m |
| 4 | Sustained heat-3 evasion > 2 min | Interceptors and spike strips | Spike strips, coordinated cut-offs | 600 m |
| 5 | Story only | Helicopter and SWAT trucks | Helicopter keeps line of sight from above | 800 m, out of helicopter view |

**State machine (per officer):** `Patrol → Investigate (last known position) → Pursue → Search → Return`.

- **Detection:** a view cone (90°, 120 m by day, 80 m at night when the player's headlights are off) plus a siren-relay network. One officer who sees the player shares the position with every unit within 300 m.
- **Escalation:** heat rises when pursuit time passes a threshold (60 s per level) or when the player commits offences while pursued.
- **Roadblocks** (heat ≥ 3): spawn at the next intersection along the player's predicted path, ≥ 120 m ahead and outside the camera view. 2 cars and barriers, with a gap that a skilled driver can thread.
- **Search:** once line of sight is broken, units drive to the last known position, then fan out along road-graph neighbors. The HUD shows search cones on the minimap.
- **Escape:** the player must stay out of sight *and* farther than the escape radius from every unit for the cooldown (10 s at heat 1–2, 15 s at heat 3+). Hiding in an alley or garage with the engine off halves the cooldown.
- **Vertical-slice tuning:** Harrow Point is only ~470 m across, so the slice scales the escape radii down to 90 / 120 / 150 / 180 / 220 m for heat 1–5 (`SLICE_HEAT_TUNING`). The table above is the open-world target. Pursuit units per heat in the slice: 1 / 2 / 4 / 5 / 6. Spike strips, PIT manoeuvres, the siren-relay network and the helicopter are not in the slice.
- **Busted:** speed < 5 km/h with any police unit within 8 m for 4 continuous seconds. Fail state in missions. In free roam, lose pending cash and respawn at a police impound.

---

## 7. Traffic and Pedestrians

| Agent | Behavior |
|---|---|
| Traffic | Follows the lane graph, keeps a gap (2 s headway), obeys signals, changes lanes, yields to sirens (pulls right), honks when blocked, swerves away from close threats and stops after collisions. Heavy impacts make it a physics object and a "wreck". |
| Pedestrians | Walk sidewalk splines and cross at crosswalks. Idle animations: phone, talk, sit. React to car horns, fast cars on the sidewalk and crashes by fleeing in a cone away from the threat. Gather to watch crashes. Call police (heat +1 after a 5 s delay) if they witness a hit-and-run. |
| Density | Driven by time of day and district. The slice targets 18 traffic cars and 24 pedestrians within 200 m. Scaled by graphics profile. |

---

## 8. Economy and Progression

### 8.1 Currencies

| Currency | Earned by | Spent on |
|---|---|---|
| **Cash** ($) | Missions, races, events, collectibles | Cars, parts, garages, properties, cosmetics |
| **Reputation** (REP) | Missions, style (drifts, near-misses, escapes) | Unlocks: crews, events, parts tiers, districts |
| **XP** | Everything | Player level, which gives skill points |

There is no premium currency in this design. Monetization (if any) is cosmetic-only and gets its own document.

### 8.2 Levels

`level = floor(sqrt(xp / 100)) + 1`, so the XP needed to reach level L is `100 × (L−1)²`.

| Level | Total XP | Typical play time |
|---|---|---|
| 2 | 100 | 10 min |
| 5 | 1,600 | 1.5 h |
| 10 | 8,100 | 7 h |
| 20 | 36,100 | 25 h |
| 30 | 84,100 | 50 h (story ends around level 25–28) |
| 50 | 240,100 | Long-term or multiplayer |

### 8.3 Reward tables (baseline)

| Activity | Cash | REP | XP | Duration |
|---|---|---|---|---|
| Story mission (chapter 1) | 2,500 | 150 | 400 | 5–8 min |
| Story mission (late game) | 12,000 | 600 | 1,500 | 10–15 min |
| Street race (1st / 2nd / 3rd) | 1,500 / 900 / 500 | 80 / 50 / 30 | 200 / 140 / 100 | 2–4 min |
| Police escape (per heat level) | 250 × heat | 40 × heat | 60 × heat | – |
| Drift zone (gold) | 600 | 60 | 120 | 1 min |
| Ghost Plate | 500 | 25 | 50 | – |

### 8.4 Prices

| Item | Price | Missions to afford (at chapter level) |
|---|---|---|
| Starter sports car | 18,000 | ~5 |
| Supercar (Nightshade R) | Story gift in the slice; 250,000 in the shop | ~20 |
| Engine Stage 1 / 2 / 3 | 4,000 / 10,000 / 22,000 | 1–3 each |
| Extra garage (4 slots) | 60,000 | ~8 |
| Property: Night Market club (+1,200 per in-game day) | 300,000 | Late game |

### 8.5 Anti-grind rules

- Repeating the same activity pays 100% → 75% → 50% (floor) in any 30-minute window. The story always pays in full.
- **Daily first-win bonus:** +50% on the first win in each activity type each day.
- Every 2 levels unlocks content (car, part, district or event), so levels are never empty numbers.
- Properties give passive income capped at 3 in-game days (≈ 2.4 real hours), so offline time doesn't stockpile money.

---

## 9. Story: THE LAST RUN

### 9.1 Premise

Halcyon City is run by people who never touch the streets. **Rio Vance**, 29, is the best getaway driver nobody has heard of. They owe money to the wrong people and plan one last job to clear the debt and leave the Meridian Coast. The job, picking up a sealed **ledger case** at the docks, is a setup. The ledger holds evidence of **Project Nightglass**, a deal between the police tactical unit and a logistics empire to use street crews as disposable smugglers. Now everyone wants Rio.

### 9.2 Cast (all original)

| Role | Character | Description |
|---|---|---|
| Protagonist | **Rio Vance** | Quiet, precise, loyal to a fault. Grew up in Ironmouth. Raised by a mechanic who disappeared. |
| Ally: mechanic | **Tamsin "Wrench" Holt** | Runs The Cellar safehouse garage. Blunt, maternal, ex-rally driver. |
| Ally: handler | **Mara Quell** | Rio's handler and oldest friend. Books the jobs and talks Rio through them by phone. Dry humor, steel nerves, carries guilt over the setup. |
| Ally: fixer | **Odessa Crane** | Information broker in Crane Tower. Her loyalty is the story's central question. |
| Rival crew | **The Hollow Saints** | Ironmouth drift crew in matte white cars. Leader: **Rook Navarro**. Honor-bound and territorial. |
| Rival crew | **Velocity Syndicate** | Corporate-funded grip racers with sponsored cars. Leader: **Juniper Vale**. Ambitious and ruthless. |
| Rival crew | **The Dust Kings** | Desert off-road clan from Redglass Flats. Leader: **Mama Sorrel**. Old-school and loyal to family. |
| Antagonist | **Captain Dorne Hale** | Commander of the city police tactical unit and enforcer of Project Nightglass. Sincerely believes order justifies anything. |
| Antagonist | **Silas Draven** | CEO of Draven Logistics, owner of Ironmouth Port. Smiling and patient. |
| Wildcard | **"Static"** | An anonymous racer who appears on the leaderboards and in chapter 6 is revealed as Rio's missing mentor. |

### 9.3 Chapter outline

| Ch. | Title | Region | Beats | Boss / set piece |
|---|---|---|---|---|
| 1 | Midnight Escape | Downtown, Ironmouth | Ledger-case pickup at Pier 9, Captain Hale's ambush, escape back to The Cellar. **This is the vertical slice.** | Heat-3 pursuit |
| 2 | Heat Signature | Downtown | Rio lies low and runs side jobs. Mara cracks the ledger case's first lock. Hale's tactical unit raids the Night Market. | Rooftop foot chase |
| 3 | Saltline | Saltline Highway | Earn the Hollow Saints' respect to cross Ironmouth. Highway convoy heist. | Race vs. Rook Navarro |
| 4 | Thin Air | Ashridge Pass | The ledger's second key sits in a mountain data vault. | Downhill duel vs. Juniper Vale |
| 5 | Dust and Blood | Redglass Flats | The Dust Kings shelter Rio. Draven's mercenaries attack. | Canyon off-road defense |
| 6 | Static | Northfield | The mentor is revealed. Runway race at the airport. Odessa's betrayal (or not; see 9.4). | Runway chase of a cargo jet |
| 7 | Nightglass | All | Choose allies and plan the final run. | Multi-crew heist on Draven Tower |
| 8 | The Last Run | All | A city-wide pursuit at heat 5. The ending is decided by earlier choices. | Final boss: Hale's interceptor and helicopter |

### 9.4 Branching decisions

| # | Chapter | Decision | Tracked flag |
|---|---|---|---|
| D1 | 2 | Hand the ledger case's first half to Odessa, or keep it | `trust_odessa` |
| D2 | 3 | Spare or expose Rook after the race (a cheating scandal) | `saints_ally` |
| D3 | 4 | Leak the vault data publicly now (more heat everywhere) or hold it | `early_leak` |
| D4 | 5 | Save the Dust Kings' garage or chase Draven's convoy | `kings_ally` |
| D5 | 6 | Forgive or abandon the mentor | `mentor_forgiven` |
| D6 | 7 | Take Draven's buyout offer | `took_buyout` |

### 9.5 Endings

| Ending | Conditions | Outcome |
|---|---|---|
| **Daylight** (expose) | Not `took_buyout`, ≥ 2 crew allies, `trust_odessa` or `early_leak` | Nightglass is exposed live. Hale is arrested and Draven flees. Rio stays and runs The Cellar legitimately. |
| **The Crown** (take over) | `took_buyout`, `saints_ally` | Rio takes over Draven's network. A dark ending that unlocks the "Kingpin" free-roam mode. |
| **Taillights** (vanish) | Not `took_buyout`, < 2 allies | Rio escapes the coast alone with the evidence and mails it anonymously. The city's fate is left ambiguous. |
| **Last Run** (sacrifice) | `mentor_forgiven`, not `early_leak`, fail-forward in the final chase | The mentor takes the fall so Rio can escape. Secret, bittersweet ending. |

Post-game free roam continues in every ending, with world state changed to match it: police density, crew territories, prices.

---

## 10. Mission Framework

Missions are **data assets** (JSON in the slice, DataAssets in UE5). The runtime is a generic state machine. Designers do not write code to add a mission.

```
MissionDefinition {
  id, name, chapter, startLocation, requirements { level, flags, vehicleClass? },
  timeLimitSec?, rewards { cash, reputation, xp, unlocks[] },
  stages: Stage[]            // ordered, may branch via `next`
  failConditions: Fail[]     // global: vehicle_destroyed, player_dead, busted, timer_expired, target_lost
}
Stage {
  id, objective { type, params, text },   // types: goto, enter_vehicle, pickup, escape_heat, reach_with_heat0, race_checkpoints, survive, deliver, follow, destroy
  onEnter[]: Action[]                     // actions: set_heat, spawn_ambush, play_cutscene, dialogue, set_weather, spawn_roadblock
  onComplete[]: Action[]
  checkpoint: bool                        // restart point on failure
  next?: stageId | Branch[]
}
```

**Lifecycle:** `Inactive → Available → Briefing → Active(stage n) → {Completed | Failed} → Debrief`. On failure, the player can retry from the last checkpoint or abandon. Checkpoints snapshot vehicle health, heat (reset to the stage start value) and elapsed time.

**Save integration:** mission completion writes `{missionId, runId, durationMs, flags}` to the local save. When the player is online, the client posts it to `/progress/missions/complete`, and the server computes the reward (see API.md).

---

## 11. Multiplayer

| Mode | Players | Description |
|---|---|---|
| Free Roam Session | Up to 16 (PC), 8 (mobile cross-play lobby) | Shared city. Join friends' events. Police are server-simulated per player. |
| Street Race | 2–8 | Circuit, sprint and drift. Ranked and unranked. PI-capped. |
| Pursuit | 2–8 | Racers vs. police players. |
| Co-op Heist | 2–4 | Driver, navigator and blocker roles in replayable heist missions. |
| Time Trials | Async | Global leaderboards with ghost replays. |

Ranked results, leaderboards and rewards are server-authoritative only (see ARCHITECTURE §5). Single-player never needs the server.

**Slice:** a separate two-player driving test arena, not part of the campaign.

---

## 12. UI and UX

**Screens:** Title / Main Menu · New Game · Continue · Settings (graphics, audio, controls, accessibility) · Character Customization · Garage · Vehicle Customization / Tuning · World Map · Mission Log · Inventory · Player Profile · Multiplayer Lobby · Friends · Leaderboards · Pause.

**HUD (driving):** speedometer and gear (bottom right) · nitro bar · vehicle damage bar · minimap with GPS route, police cones and objective marker (bottom left) · current objective (top left) · mission timer · heat stars (top right) · notifications feed (right).
**HUD (on foot):** health and stamina arcs, interaction prompt, minimap, objective.

**Input:** every action is bound for keyboard and mouse, controller (XInput/standard gamepad) and touch. Touch layout: left steering slider or virtual stick, right-side gas and brake pedals, handbrake, nitro and camera buttons. Layout is customizable, with an auto-accelerate option.

---

## 13. Audio Direction

- **Engines:** layered RPM-banded loops per car plus a synthesized intake and exhaust layer, with load-based crossfade and backfire pops on lift-off. The slice synthesizes engines in real time.
- **Tires:** squeal pitch and volume driven by slip ratio and angle. Surface layers (asphalt, gravel, wet).
- **World:** district ambient beds, distant sirens, rain, traffic hiss, crowd murmur.
- **Police:** wail and yelp sirens with Doppler. Radio chatter barks keyed to heat state.
- **Music:** original electronic, synthwave and trap-influenced score. Dynamic layers rise with heat and speed. In-game radio has 3 fictional stations of original or commercially licensed tracks.
- **Dialogue:** in-car comms via radio processing. Subtitles always available.
- **Spatial:** HRTF on headphones, plus occlusion in tunnels and alleys.

---

## 14. Accessibility

Remappable controls on every device · hold/toggle options · auto-accelerate and braking assist · steering assist and counter-steer slider · colorblind modes for heat, minimap and route · subtitles with speaker names, size and background options · camera shake and motion-blur toggles · HUD scale 75–150% · difficulty presets for police aggression and timers · one-handed touch layout · pause anywhere in single-player.

---

## 15. Vertical Slice: MIDNIGHT ESCAPE

**Goal:** prove the core fantasy (on-foot to car to drive to pursuit to escape to bank) in one replayable 5–8 minute mission.

### 15.1 Content

| Item | Spec |
|---|---|
| District | **Harrow Point**, a small night-time downtown grid, about 6×6 blocks with streetlights and lit windows, with Ironmouth docks on one edge and The Cellar safehouse on another |
| Protagonist | Rio, third person: walk, run, jump, enter and exit vehicles |
| Vehicle | Aurex Nightshade R: acceleration, braking, drifting, nitro, gears, damage, recovery |
| Traffic | Lane-following cars that stop for obstacles |
| Pedestrians | Sidewalk walkers who flee from danger |
| Police | Detection, pursuit, heat 1–3, roadblocks at heat 3, search, escape, busted |
| Safehouse | The Cellar: garage drop-off point, save point and reward banking |
| Save/load | Local save of cash, reputation, XP, mission completion and car state. Optional online sync. |
| Input | Keyboard, controller and touch |
| Multiplayer | A separate 2-player driving test arena |

### 15.2 Mission flow

| Stage | Objective | Actions | Checkpoint |
|---|---|---|---|
| 0. Intro | Cutscene: Mara, on the phone, explains the pickup. Letterbox and flyover. | `play_cutscene`, `dialogue` | – |
| 1. Get to the car | Walk from The Cellar to the Nightshade R | – | ✓ |
| 2. Drive to the docks | Reach Pier 9 (GPS route) | `dialogue` | – |
| 3. Pickup | Stop in the marker for 2 s | Ledger case collected. Cutscene beat: "It's a setup." | – |
| 4. Ambush | Escape Captain Hale's unit | `set_heat 3`, `spawn_ambush` (3 cars), roadblocks enabled | ✓ |
| 5. Go home clean | Reach The Cellar garage with heat 0 | Entering at heat > 0 shows "Lose the cops first." | – |
| 6. Outro | Cutscene: Tamsin and Mara open the ledger case. Rewards screen. | `dialogue`, `grant_rewards`, save | – |

**Time limit:** 10 minutes for the whole mission.
**Fail conditions:** vehicle destroyed · busted · timer expired. Retry restarts from the last checkpoint.
**Rewards:** 2,500 cash · 150 reputation · 400 XP (the server authority values are in API.md). Minimum plausible duration is 60 s.
**Success metrics (playtest):** ≥ 70% of first-time players finish within 3 attempts. Average completion is 5–8 minutes. Players rate "felt chased" ≥ 4/5.
