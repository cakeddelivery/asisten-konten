# Referensi visual untuk video AsKO

[Template JSON](video-prompt.template.json) memakai ID aset sebagai rujukan ke file foto yang diunggah. Ganti ID contoh dengan ID aset yang sebenarnya. Saat menyiapkan satu footage, lampirkan file foto untuk karakter yang tercantum di `characterIds`. Validasi bahwa semua ID karakter, latar, dan aset berasal dari profil yang sama.

`lockIdentity: true` mempertahankan kumpulan foto referensi yang sama untuk karakter tersebut dalam satu video, termasuk saat render ulang. Simpan versi referensi bersama draft agar perubahan foto profil tidak mengubah draft yang sudah dibuat. Ekspresi dan pose dapat mengikuti arahan footage. Generator dapat menghasilkan wajah yang menyimpang meski memakai referensi tetap. Tinjau hasil per footage dan ulangi pengambilan yang tidak cocok sebelum ekspor.

`backgroundId` mengatur latar per footage. Nilai `null` berarti footage itu tidak memakai foto latar profil. Untuk `composite_original`, gunakan foto asli sebagai lapisan latar dan gabungkan subjek di atasnya. Terapkan hanya penyesuaian kualitas dan cahaya dalam `allowedAdjustments`. Pertahankan objek, tata letak, dan komposisi foto. Gunakan padding bila rasio berbeda agar foto tidak perlu dipotong atau diperluas dengan AI.

Paket Free tetap menampilkan menu Model Karakter dalam keadaan terkunci. Template ini mendefinisikan input untuk alur render. Workspace saat ini masih menghasilkan storyboard teks sehingga unggah aset, penguncian versi, dan komposit latar belum tersedia di aplikasi.
