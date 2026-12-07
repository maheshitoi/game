# PROJECT OVERDRIVE — Asset Production Plan

Version 0.1 (2026-12-04) · Owner: Art Director / Audio Director
Related: [GDD.md](GDD.md), [ARCHITECTURE.md](ARCHITECTURE.md)

## 1. Vertical slice (web): all procedural, all original

Every asset in MIDNIGHT ESCAPE is generated at runtime by our own code. There are **no third-party models, textures, fonts or sounds**, so there is zero licensing risk.

| Asset | How it's made | Where |
|---|---|---|
| Harrow Point district | Code-generated road grid, sidewalks, lane markings, instanced buildings with varied heights | `game/src/world` |
| Building windows, signage, road textures | Canvas 2D textures drawn at startup (power-of-two sizes) | `game/src/world` |
| Aurex Nightshade R | Low-poly composed geometry (body, cabin, wheels, lights) with PBR materials and emissive lights | `game/src/vehicle` |
| Traffic and police cars | The same generator with different proportions and paint. Police livery and light bar. | `game/src/vehicle`, `game/src/ai` |
| Characters (Rio, pedestrians) | Articulated primitive humanoids with procedural walk, run and jump animation | `game/src/player`, `game/src/ai` |
| Docks, safehouse, props | Containers, cranes, garage door, streetlights, barriers: instanced primitives | `game/src/world` |
| Particles (smoke, sparks, fire, nitro) | Pooled sprites with canvas-generated soft textures | `game/src/vehicle` |
| Engine, tires, sirens, impacts, ambience | WebAudio synthesis (oscillators, filtered noise, envelopes) | `game/src/audio` |
| UI | HTML/CSS with system font stack and inline SVG icons | `game/src/ui` |
| Dialogue | On-screen subtitles only (no VO in the slice) | `game/src/mission` |

## 2. Production asset categories and pipelines (UE5)

| Category | Count (launch) | Pipeline | Owner |
|---|---|---|---|
| Hero vehicles | 30 cars + 6 motorcycles | Concept → high-poly (Maya/Blender) → game mesh + LODs → Substance texturing → UE import → Chaos setup → handling tuning → damage morphs | Vehicle art + vehicle engineering |
| Traffic and police vehicles | 25 | Simplified hero pipeline. Shared interior. 3 LODs + imposter. | Vehicle art |
| Characters | 12 story + 40 ambient variants | Concept → sculpt (ZBrush) → retopo → MetaHuman-compatible rig or custom rig → Substance → groom | Character art |
| Animation | ~1,200 clips | Mocap (licensed studio sessions) → cleanup (MotionBuilder) → Motion Matching database | Animation |
| Environment kits | 6 region kits (~400 modular pieces each) | Blockout → modular kit → Nanite meshes (PC) + LOD chains (mobile) → PCG rules → World Partition | Environment art |
| Materials | ~600 master/instance | Master materials per surface type. Weather (wetness, dust) layers. Mobile fallbacks. | Tech art |
| VFX | ~150 Niagara systems | Spec → Niagara → scalability per platform tier | VFX |
| Audio | ~4,000 sound files, 36 engine sets | Field recording (own sessions) or licensed libraries → MetaSounds/Wwise | Audio |
| Music | ~3 h original score + radio | Commissioned composers, work-for-hire, full buyout | Audio director |
| Dialogue | ~6,000 lines × languages | Script → casting → studio VO → lip-sync | Narrative + audio |
| UI | ~40 screens | Figma → Common UI widgets → platform variants | UI/UX |

## 3. Budgets per platform tier

| Asset | PC High | PC Low / Mobile High | Mobile Mid | Mobile Low |
|---|---|---|---|---|
| Hero car (LOD0) | 250k tris (Nanite-eligible body), 4K textures | 80k tris, 2K | 40k tris, 1K | 20k tris, 1K |
| Traffic car (LOD0) | 60k, 2K | 25k, 1K | 12k, 512 | 6k, 512 |
| Story character | 120k, 4K | 50k, 2K | 25k, 1K | 12k, 1K |
| Ambient pedestrian | 30k, 2K | 15k, 1K | 8k, 512 | 4k, 512 |
| Building (modular, per instance) | Nanite | 15k, 2K atlas | 6k, 1K atlas | 3k, 512 atlas |
| Visible triangles per frame | Nanite-managed | 3M | 1.2M | 600k |
| Draw calls | 3,000 | 1,500 | 600 | 300 |
| Texture memory | 6 GB | 2 GB | 1 GB | 600 MB |
| Texture compression | BC7 / BC5 | BC7 / ASTC 6×6 | ASTC 6×6 | ASTC 8×8 |
| Simultaneous audio voices | 128 | 64 | 32 | 24 |

LOD rule: each LOD step halves the triangles. Imposters beyond 300 m (PC) or 150 m (mobile).

## 4. Licensing rules

1. **Original or commercially licensed only.** Every asset in source control has an entry in `assets/LICENSES.csv`: asset, author, source, license type, proof link, date.
2. **No real-world vehicle brands, models, logos or recognizable designs** unless the publisher holds a signed manufacturer license. Until then, all vehicles come from fictional manufacturers.
3. No real company logos, real music tracks, real people's likenesses or real places by name.
4. Licensed asset-store content needs commercial and redistribution rights for every target platform. Editorial-only or NC licenses are banned.
5. AI-generated content is allowed only where legal has approved the tool and its terms, and it is logged like any other asset.
6. Contracted work is work-for-hire with full IP assignment.

## 5. Fictional manufacturers

| Manufacturer | Identity | Lineup examples |
|---|---|---|
| **Aurex** | Exotic hypercar house. Sharp angular design, glowing light signatures. | **Aurex Nightshade R** (the slice supercar: mid-engine V10-style, 320 km/h), Aurex Halo |
| **Kessler-Haupt** | Precise grand tourers and muscle-GTs | Rennhaus 8, Kessler-Haupt Sentrum (police interceptor) |
| **Tanaka-Rho** | Tuner-culture sports cars and motorcycles | Kaze S, Hayate 1000 (motorcycle) |
| **Ridgeback** | Trucks, SUVs, off-road | Sentinel (SUV), Dune Fang (off-road buggy) |

Each manufacturer gets an original logo and design language guide (grille, light shape, proportions) before Milestone 8.
