# Vehicle assets

| File | Source | Author | Licence |
|---|---|---|---|
| `nightshade_hero.glb`, `sedan_lod.glb` | "CarConcept" from the Khronos glTF Sample Assets, https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept | Eric Chadwick, Darmstadt Graphics Group GmbH (2024) | CC BY 4.0, https://creativecommons.org/licenses/by/4.0/ |

Changes made for this game (allowed under CC BY 4.0):
- material variants removed (paint is recoloured at runtime), wipers, pedals and engine block removed
- hero LOD: meshes simplified to ~90k triangles, textures resized to ≤1024 px WebP, meshopt-compressed
- traffic LOD: interior, brakes and small details removed, simplified to ~12k triangles, 256 px textures
- the licence-plate texture (which carried the Khronos logo) is replaced at runtime by an original plate; the in-game names (Aurex Nightshade R, HCPD Interceptor, Hollow Saints racer) are fictional

Rebuild: `node tools/build-car-assets.mjs CarConcept.glb` (see the header of that script). The source file is not stored in the repo.

## Everyday traffic, taxi and police cars

All four are CC0 1.0 (public domain) models published by Open Robotics on Gazebo Fuel. Licences were checked via the Fuel API on 2026-12-05.

| File | Fuel model | Author | Licence |
|---|---|---|---|
| `traffic_sedan.glb` (traffic, taxi, police) | https://app.gazebosim.org/OpenRobotics/fuel/models/Prius%20Hybrid | Ian Chen, Open Robotics | CC0 1.0 |
| `traffic_hatch.glb` | https://app.gazebosim.org/OpenRobotics/fuel/models/Hatchback | Nate Koenig, Open Robotics | CC0 1.0 |
| `traffic_suv.glb` | https://app.gazebosim.org/OpenRobotics/fuel/models/SUV | Nate Koenig, Open Robotics | CC0 1.0 |
| `traffic_pickup.glb` | https://app.gazebosim.org/OpenRobotics/fuel/models/Pickup | Nate Koenig, Open Robotics | CC0 1.0 |

Changes made: converted to glTF and scaled to city-car size. Wheels are split into separate nodes, interiors removed, and manufacturer badges painted out of the textures. Paint and light masks were added for per-car colours and switchable lights. In-game names are fictional (Meridian Aero, Pell Civetta, Bastion Ridgeline, Talon Workhorse). Rebuild: `node tools/build-traffic-cars.mjs`.
