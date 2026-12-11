import { cleanupMaterials, sweepOrphanObjects } from './materials.js';
export default {
  async scheduled(_controller, env, context) {
    context.waitUntil((async () => {
      const result = await cleanupMaterials(env, 1000);
      console.log('Task materials cleanup', JSON.stringify(result));
      console.log('Task materials orphan scan', JSON.stringify(await sweepOrphanObjects(env)));
      if (result.remaining) console.warn('Cleanup work remains; next scheduled run will retry.');
    })());
  }
};
