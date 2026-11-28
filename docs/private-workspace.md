# Ruang kerja privat AsKO

Gunakan Node.js 24 dan server dengan volume persisten. Saat keempat pengaturan berikut tersedia, dashboard memerlukan login di halaman `/login` (username `owner`, atau nama yang diatur di `ASKO_OWNER_USERNAME`, dan kata sandi `ASKO_PRIVATE_PASSWORD`). Setelah login, browser memegang cookie sesi (HttpOnly, Secure, 30 hari) dan tombol **Keluar** ada di menu dashboard. Mengganti kata sandi mengeluarkan semua browser. Connector dan skrip tetap memakai HTTP Basic (`owner` + kata sandi) di header. Konfigurasi sebagian menutup akses. Instalasi tanpa pengaturan tersebut tetap menampilkan demo.

| Pengaturan | Nilai |
|---|---|
| `ASKO_PRIVATE_ORIGIN` | Origin HTTPS deployment, misalnya `https://asistenkonten.my.id`, tanpa path atau garis miring akhir. |
| `ASKO_PRIVATE_PASSWORD` | Kata sandi acak minimal 32 karakter, dibuat dengan pengelola kata sandi. |
| `ASKO_STORAGE_KEY` | Kunci acak 32 byte dalam format 64 karakter hex. Simpan cadangannya di penyimpanan rahasia. |
| `ASKO_DB_PATH` | Path absolut file SQLite dalam direktori volume persisten yang bisa ditulis proses AsKO. |

Pasang reverse proxy dengan TLS valid, arahkan ke Next.js lewat jaringan privat, dan batasi port Next.js agar hanya bisa diakses proxy. Batasi laju permintaan autentikasi dan ukuran request di proxy. Login dibatasi 10 percobaan gagal per 15 menit per alamat IP dan hanya diterima dari origin AsKO sendiri. Gunakan satu pemilik tepercaya. Jalankan backup SQLite melalui fasilitas backup yang konsisten dan uji pemulihan bersama kunci enkripsinya. Simpan file database di luar direktori web dan batasi izin file ke akun layanan.

Mode privat mulai dengan ruang kerja kosong. Data demo tetap ada di browser sampai pengguna menghapusnya. SQLite menyimpan payload terenkripsi. Jika tab lain menyimpan lebih dulu, server menolak versi lama dan dashboard meminta pengguna memuat ulang. Situs tetap memerlukan konfigurasi HTTPS dan pengujian pada host tujuan sebelum dipakai untuk data bisnis.
