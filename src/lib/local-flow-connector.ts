export type LocalFlowProfile = {id:string; email:string; credits:number; connected:boolean; lastSeen:string};
export function chooseLocalFlowProfile(profiles: readonly LocalFlowProfile[], required: number) {
  return [...profiles]
    .filter(profile => profile.connected && profile.credits >= required)
    .sort((a,b) => b.credits-a.credits || a.lastSeen.localeCompare(b.lastSeen))[0];
}
