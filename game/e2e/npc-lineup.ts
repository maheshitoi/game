// npc-life dev helper (loaded by e2e/npc-inspect.mjs through the Vite dev server): renders a lineup
// of character bodies on a grey floor high above the city, using its own camera.
import * as THREE from 'three';
import { Humanoid, type CharacterVariant } from '../src/player/Humanoid';

export function lineup(mode: string): string[] {
  const g = (window as unknown as { overdrive: { scene: THREE.Scene; renderer: THREE.WebGLRenderer; frame: unknown } }).overdrive;
  const scene = g.scene;
  const base = new THREE.Vector3(0, 300, 0);
  const grp = new THREE.Group();
  grp.position.copy(base);
  scene.add(grp);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 20), new THREE.MeshStandardMaterial({ color: 0x777777 }));
  floor.rotation.x = -Math.PI / 2;
  grp.add(floor);
  const light = new THREE.DirectionalLight(0xffffff, 2.5);
  light.position.set(5, 10, 8);
  grp.add(light, new THREE.AmbientLight(0xffffff, 0.8));
  const people: Humanoid[] = [];
  const variants: CharacterVariant[] | null = mode === 'story' ? ['rio', 'mara', 'tamsin', 'odessa', 'rook', 'hale', 'officer'] : null;
  const n = variants ? variants.length : 10;
  const salt = mode.charCodeAt(0) * 101;
  // 'men' / 'menclose': only male civilians (seeds filtered by body)
  const menSeeds: number[] = [];
  if (mode.startsWith('men')) for (let s = 1; menSeeds.length < n; s++) { const h = new Humanoid('civilian', s * 7919); if (h.model === 'man') menSeeds.push(s * 7919); h.dispose(); }
  for (let i = 0; i < n; i++) {
    const h = variants ? new Humanoid(variants[i], i) : new Humanoid('civilian', menSeeds.length ? menSeeds[i] : (i + 1) * 7919 + salt);
    h.root.position.set((i - (n - 1) / 2) * 0.95, 0, 0);
    grp.add(h.root);
    people.push(h);
  }
  const pose = mode === 'walk' ? 1.4 : 0;
  if (mode === 'gest' || mode === 'side') {
    const set: [string, string][] = [['none', 'stand'], ['talk', 'stand'], ['phone', 'stand'], ['call', 'stand'], ['window', 'stand'], ['none', 'sit'], ['phone', 'sit'], ['cower', 'cower'], ['wave', 'stand'], ['lookAround', 'stand']];
    people.forEach((h, i) => {
      h.setGesture(set[i][0] as never);
      h.setPosture(set[i][1] as never);
      if (mode === 'side') h.root.rotation.y = Math.PI / 2;
      if (set[i][1] === 'sit') {
        const bench = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.44, 0.45), new THREE.MeshStandardMaterial({ color: 0x6a4a30 }));
        bench.position.set(h.root.position.x, 0.22, 0);
        grp.add(bench);
      }
    });
  }
  for (let k = 0; k < 60; k++) for (const h of people) h.animate(0.033, pose, 'ground');
  const cam = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.1, 100);
  const close = mode === 'menclose';
  cam.position.copy(base).add(close ? new THREE.Vector3(-2.85, 1.6, 2.2) : new THREE.Vector3(0, 1.1, 9.5));
  cam.lookAt(base.clone().add(close ? new THREE.Vector3(-2.85, 1.35, 0) : new THREE.Vector3(0, 0.95, 0)));
  g.frame = () => {};
  g.renderer.render(scene, cam);
  return people.map((h) => h.model);
}
