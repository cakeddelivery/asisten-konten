export const themeStorageKey = 'asiko-theme';
// Runs before the first paint (inlined in the root layout). Default is light for
// every new member; only an explicit saved choice switches to dark.
export const themeScript = `document.documentElement.classList.add('js');try{var t=localStorage.getItem('${themeStorageKey}');document.documentElement.dataset.theme=t==='dark'?'dark':'light'}catch(e){document.documentElement.dataset.theme='light'}`;
