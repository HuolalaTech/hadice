(() => {
  const HOOK_KEY = '__hadiceArkHook';
  try {
    if (globalThis[HOOK_KEY] && typeof globalThis[HOOK_KEY].uninstall === 'function') {
      globalThis[HOOK_KEY].uninstall();
    }
  } catch (e) {}
})();
