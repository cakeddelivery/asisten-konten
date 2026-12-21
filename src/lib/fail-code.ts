// The code of a failed render as the dashboard shows it. Shared by the server and the browser (no imports).
// The error may arrive wrapped in the pilot's JSON reply ({ "error": "browserType.connectOverCDP: …" }), so the
// attach failure is recognised anywhere in the text. Terminal colour codes from the pilot's log are removed.
const clean = (error: string | null | undefined) => (error ?? '').replace(/\u001b\[[0-9;]*m|\\u001b\[[0-9;]*m/g, '');
// The original message, for the "Detail teknis" fold, when the dashboard shows it in other words; undefined otherwise.
export function failDetail(error: string | null | undefined) {
  const text = clean(error).trim();
  return text && text !== failCode(error) ? text.slice(0, 400) : undefined;
}
export function failCode(error: string | null | undefined) {
  const text = clean(error);
  if (/connectOverCDP|<ws preparing>/.test(text)) return 'flow_unreachable';
  const inner = /^\s*\{\s*"error"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
  const plain = inner ? inner.replace(/\\n/g, ' ').replace(/\\(.)/g, '$1').trim().slice(0, 300) : text;
  // The pilot could not find a button on the Flow page (Flow changed its layout). Whether credits were spent is not
  // known from this text alone; a connector that checked the balance reports flow_ui_changed instead.
  if (/^locator\.\w+: Timeout|waiting for (getBy|locator)/.test(plain)) return 'flow_page_changed';
  // Google's own limit on how much one account may generate ("You've reached your usage limit"): the pilot says
  // nothing was charged, and another account can make the video.
  if (/usage limit|reached your (daily )?limit|batas penggunaan/i.test(plain) && /nothing was charged|flow_usage_limit/i.test(plain)) return 'flow_usage_limit';
  if (plain === 'flow_usage_limit') return plain;
  return plain;
}

// Render failures in the owner's words. Shared by the dashboard and the server's urgent notices.
const failNames: Record<string, string> = {
  no_profile: 'tidak ada akun Flow yang siap dengan kredit cukup', flow_not_ready: 'Flow belum siap (login atau proyek)',
  insufficient_credits: 'kredit Flow kurang', flow_policy_refused: 'Flow menolak isi video', flow_render_timeout: 'render terlalu lama',
  creator_unavailable: 'TikTok belum mengizinkan posting', invalid_caption: 'caption kosong atau terlalu panjang',
  pilot_not_configured: 'renderer Flow belum diatur di PC', draft_not_scheduled: 'jadwalnya dihapus',
  render_interrupted: 'render terputus (PC mati atau connector dinyalakan ulang saat merender)',
  not_ready_to_render: 'connector belum bisa merender (pilot Flow atau jendela Flow belum diatur)',
  flow_unreachable: 'Chrome Flow tidak menjawab sebelum render dimulai (kredit belum terpakai, dicoba lagi otomatis)',
  flow_ui_changed: 'Google Flow mengubah tampilannya, jadi robot render belum menemukan tombolnya (kredit tidak terpakai, dicoba lagi otomatis)',
  flow_page_changed: 'Google Flow mengubah tampilannya, jadi robot render belum menemukan tombolnya',
  flow_usage_limit: 'akun Flow ini mencapai batas pemakaian dari Google (kredit tidak terpakai; dicoba di akun lain otomatis)',
  delivery_pending: 'video sudah jadi tapi server belum bisa menerimanya; connector menyimpan klipnya dan mengirim ulang sendiri',
  no_active_flow_slot: 'belum ada slot Flow aktif; aktifkan slot di Akun Terhubung',
  active_flow_slot_unconnected: 'slot Flow aktif belum terhubung ke akun; hubungkan dulu di Akun Terhubung',
  active_flow_slot_insufficient: 'saldo slot Flow aktif tidak cukup; aktifkan slot lain di Akun Terhubung',
  active_flow_slot_not_ready: 'slot Flow aktif belum siap (login/sesi); periksa di Akun Terhubung',
  flow_balance_wait: 'menunggu saldo kredit Flow terbaca/terisi ulang',
  brief_invalid: 'data video belum lengkap untuk dirender; periksa brief-nya',
  slot_constraint_invalid: 'pengaturan slot Flow tidak valid; periksa di Akun Terhubung',
  account_not_ready: 'akun Flow aktif belum siap di mesin connector; periksa di Akun Terhubung',
  account_not_detected: 'akun Flow aktif belum terdeteksi di mesin connector; login/pindai ulang',
  profile_not_detected: 'jendela Flow akun aktif belum terdeteksi; buka Layar connector',
  machine_mismatch: 'mesin connector yang memegang akun aktif belum online',
  delivery_expired: 'video jadi tapi server tidak bisa dihubungi selama 3 hari; klip asli ada di folder output Flow',
  tiktok_no_active_slot: 'belum ada slot TikTok aktif untuk profil ini; posting berhenti dan tidak dialihkan ke akun lama — aktifkan slot di Akun Terhubung',
  tiktok_slot_revoked: 'akun TikTok tujuan sudah dicabut; posting berhenti — aktifkan slot lain di Akun Terhubung',
  account_slot_revoked: 'akun slot sudah dicabut; hasilnya tidak diposting',
  delivery_direct_review: 'video sudah jadi tetapi postingnya berhenti untuk ditinjau',
  claim_invalid_empty: 'jawaban antrean dari server tidak dikenali connector (versi connector/server belum selaras); perbarui connector mesin ini, antrean dicoba lagi otomatis',
  higher_priority_machine_available: 'menunggu mesin prioritas (PC) mengambil pekerjaan; VPS fallback bila PC tidak siap',
  storyboard_pending: 'menunggu storyboard scene selesai digambar di Flow',
  storyboard_qc_fix: 'storyboard perlu perbaiki (QC scene belum lulus)',
  storyboard_qc_unverified: 'storyboard belum terverifikasi QC',
  storyboard_owner_pending: 'storyboard menunggu persetujuan pemilik',
  storyboard_regenerate: 'scene storyboard menunggu regenerate',
  connector_error: 'connector melaporkan kendala terakhir; antrean tetap dicoba otomatis di mesin yang segar',
  qc_regenerated: 'QC sistem membuat ulang video; posting otomatis dilanjutkan',
  ai_label_not_set: 'label AI belum aktif; video tidak diposting dan dicoba lagi otomatis',
  content_check_not_set: 'pengecekan konten belum aktif; video tidak diposting dan dicoba lagi otomatis',
  schedule_retry: 'penjadwalan TikTok dicoba lagi otomatis',
  schedule_unavailable: 'penjadwalan TikTok belum berhasil sesudah dicoba otomatis; video tetap tayang tepat pada jamnya',
  resource_held: 'pekerjaan baru ditahan agar mesin tetap responsif (RAM/swap/disk); dicoba lagi otomatis',
  render_failed: 'render gagal di Flow; dicoba lagi otomatis (bila berulang, perlu tindakan pemilik)',
  flow_render_failed: 'scene gagal dibuat Flow; dicoba lagi otomatis',
  flow_queue_failed: 'Flow tidak menerima antrean scene; dicoba lagi otomatis',
  flow_result_mismatch: 'hasil Flow tidak lengkap; dicoba lagi otomatis',
  flow_file_missing: 'file video hasil Flow tidak ditemukan; dicoba lagi otomatis',
  flow_file_empty: 'file video hasil Flow kosong; dicoba lagi otomatis',
  prompt_missing: 'prompt scene kosong; brief diperiksa lalu dicoba lagi otomatis',
  chrome_not_found: 'Chrome tidak ditemukan di mesin connector; dicoba lagi otomatis',
  chrome_not_started: 'Chrome connector gagal mulai; watchdog membuka lagi otomatis',
  chrome_unreachable: 'Chrome connector tidak menjawab; dicoba lagi otomatis',
  skipped_overdue: 'dilewati karena jadwalnya terlewat; tidak di-retry sistem (Coba lagi hanya bila Anda pencet)',
  disk_free_low: 'ruang disk mesin connector hampir habis; pekerjaan ditahan sampai longgar',
  flow_quote_exceeded: 'Flow memberi harga di atas batas untuk gambar gratis ini di akun itu; dicoba di akun lain otomatis',
  storyboard_failed: 'gambar storyboard gagal dibuat di Flow; dicoba lagi otomatis terbatas, lalu fallback foto produk (QC tetap mengunci render)',
  storyboard_finish_failed: 'hasil gambar storyboard gagal disimpan/diverifikasi server; dicoba lagi otomatis terbatas',
};
// A failure as the owner reads it: known codes by name, a raw tool error (JSON from the pilot) unwrapped.
export function failName(reason: string | null | undefined) {
  const code = failCode(reason);
  return failNames[code] ?? (code || 'render gagal');
}
