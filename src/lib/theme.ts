export const themeStorageKey = 'asiko-theme';
// Runs before the first paint (inlined in the root layout) so a saved dark theme never flashes light.
export const themeScript = `document.documentElement.classList.add('js');try{var t=localStorage.getItem('${themeStorageKey}');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}`;
