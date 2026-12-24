'use client';

import { useState } from 'react';
import { defaultFlowDuration, durationLabel, flowClipDurations, flowCreditEstimate, flowMaxClips, type FlowResolution } from '@/lib/domain';

const numbers = new Intl.NumberFormat('id-ID');
const resolutions: FlowResolution[] = ['360p', '720p'];

// Where the user picks how long and how sharp the video is. The credit estimate follows the choice at once.
// The estimate is what the Flow playbook quotes for Omni 1.2 Flash; Flow's own quote at render time is final.
export function DurationPicker({ azkaMode = false }: { azkaMode?: boolean }) {
  const [duration, setDuration] = useState<string>(defaultFlowDuration);
  const [resolution, setResolution] = useState<FlowResolution>('360p');
  const credits = flowCreditEstimate(duration, resolution);
  return <>
    <label>Durasi video<select name="duration" value={duration} onChange={event => setDuration(event.target.value)}>
      {flowClipDurations.map(value => <option key={value} value={value}>{durationLabel(value, resolution, azkaMode)}</option>)}
    </select></label>
    {azkaMode
      ? <label>Resolusi<input name="resolution" value="720p" readOnly aria-readonly="true"/></label>
      : <label>Resolusi<select name="resolution" value={resolution} onChange={event => setResolution(event.target.value as FlowResolution)}>
        {resolutions.map(value => <option key={value} value={value}>{value}{value === '720p' ? ' · tajam' : ' · hemat kredit'}</option>)}
      </select></label>}
    <p className="full" role="status" aria-live="polite">{azkaMode
      ? <>Video {duration} detik dibuat azka 720p, lalu diposting otomatis ke TikTok.</>
      : <>Estimasi tagihan: <b>{numbers.format(credits)} kredit Flow</b> untuk video {duration} detik {resolution}
        {' '}· paling banyak {flowMaxClips} klip (3 sambungan). Biaya akhir mengikuti penawaran Flow saat render.</>}</p>
  </>;
}
