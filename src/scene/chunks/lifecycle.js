/**
 * World version guard & explicit GPU resource disposal helpers (E04).
 *
 * Resource ownership contract:
 * - World / Chunk exclusive geometry: disposed when group/chunk is cleared.
 * - `userData.sharedMaterials = true`: per-batch cloned geometry is disposed; shared material stays alive.
 * - `userData.sharedResources = true`: InstancedMesh instance buffers are disposed; shared geometry & material stay alive.
 */

export class WorldLifecycleGuard {
  constructor() {
    this._version = 0;
  }

  get version() {
    return this._version;
  }

  advanceWorld() {
    this._version++;
    return this._version;
  }

  captureToken() {
    return this._version;
  }

  isCurrent(token) {
    return token === this._version;
  }
}

export function disposeObjectTree(obj, stats = null) {
  if (!obj) return;
  if (Array.isArray(obj.children)) {
    for (let i = 0; i < obj.children.length; i++) {
      disposeObjectTree(obj.children[i], stats);
    }
  }
  // Instance buffers belong to the batch even when its geometry is shared.
  if (obj.isInstancedMesh && typeof obj.dispose === 'function') {
    obj.dispose();
    if (stats) stats.instancedMeshesDisposed++;
  }
  if (obj.userData?.sharedResources) return;
  if (obj.geometry && typeof obj.geometry.dispose === 'function') {
    obj.geometry.dispose();
    if (stats) stats.geometriesDisposed++;
  }
  if (!obj.userData?.sharedMaterials && obj.material) {
    if (Array.isArray(obj.material)) {
      obj.material.forEach(m => {
        if (m && typeof m.dispose === 'function') {
          m.dispose();
          if (stats) stats.materialsDisposed++;
        }
      });
    } else if (typeof obj.material.dispose === 'function') {
      obj.material.dispose();
      if (stats) stats.materialsDisposed++;
    }
  }
}

export function clearObjectGroup(group, stats = null) {
  if (!group || !Array.isArray(group.children)) return;
  while (group.children.length > 0) {
    const obj = group.children.pop();
    disposeObjectTree(obj, stats);
  }
}
