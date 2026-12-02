import { Hono } from "hono";
import { getDb } from "./db";
import { requireAuth, clientIp } from "./auth";
import { logAktivitas, aktorAdmin } from "./log";
import { buildXlsx } from "./xlsx";

// ===========================================================================
// Menu Hasil Asesmen (admin) — halaman tersendiri (hasil.html), bukan panel
// di admin.html. Dua versi dari satu payload yang sama:
//   - lengkap: kartu per kelompok (anggota + NIS, produk/cabang atau judul
//     penampilan, matriks penilai x kategori, rata-rata, deskripsi, galeri
//     foto kelompok di bawah Deskripsi)
//   - ringkas: satu baris per murid (No, Nama, NIS, Kelas, Nilai Akhir,
//     Deskripsi) — nilai adalah nilai kelompoknya, karena nilai di sistem
//     ini per kelompok, bukan per murid.
// Aturan hitung (keputusan audit 2026-10-28, disetujui Pak Gun):
//   - nilai satu penilai = rata-rata 4 skor kategorinya (0–100), hanya
//     untuk penilai LENGKAP (4/4 kategori); penilai sebagian tidak ikut.
//   - Nilai Akhir kelompok = rata-rata nilai para penilai lengkap,
//     dibulatkan ke bilangan bulat terdekat (pembulatan hanya di akhir,
//     dari skor mentah). Tanpa penilai lengkap -> null ("Belum dinilai").
//   - Deskripsi: per kategori, dari kriteria yang dipilih para penilai
//     lengkap, ambil yang tertinggi (skor tersimpan tertinggi; seri ->
//     paling sering dipilih; masih seri -> skor_min tertinggi), lalu
//     rangkai menjadi SATU KALIMAT yang humanis: satu fragmen per
//     kategori (ditentukan kode kategori + tingkatnya, bukan nama
//     kriteria — nama kriteria bisa diubah admin), digabung ", " dan
//     "dan" sebelum fragmen terakhir. Contoh tingkat atas (projek):
//     "Sangat kreatif, memiliki penalaran kritis yang tinggi, sangat
//     kompak saat membuat, dan kualitas produk yang dihasilkan sangat
//     baik". Tanpa penilai lengkap -> "Belum dinilai".
//   - Peringkat memakai pola Hasil lama: nilai sama = peringkat sama
//     (1, 2, 2, 4), kelompok tanpa nilai di akhir tanpa peringkat.
// Panel Hasil lama (/api/hasil, /api/senam/hasil) tidak disentuh.
// ===========================================================================

const hasilAsesmen = new Hono();

function sec(method: "get", path: string, ...handlers: any[]) {
  (hasilAsesmen as any)[method](path, requireAuth, ...handlers);
}

function bad(c: any, msg: string, status = 400) {
  return c.json({ error: msg }, status);
}

type Modul = "projek" | "senam";

const MODUL: Record<
  Modul,
  {
    label: string;
    kategori: string;
    kriteria: string;
    kelompok: string;
    anggota: string;
    penilaian: string;
    foto: string;
  }
> = {
  projek: {
    label: "Projek",
    kategori: "kategori",
    kriteria: "kriteria",
    kelompok: "kelompok",
    anggota: "siswa",
    penilaian: "penilaian",
    foto: "foto",
  },
  senam: {
    label: "Senam",
    kategori: "senam_kategori",
    kriteria: "senam_kriteria",
    kelompok: "senam_kelompok",
    anggota: "senam_anggota",
    penilaian: "senam_penilaian",
    foto: "senam_foto",
  },
};

const bulat1 = (v: number) => Math.round(v * 10) / 10;

// ---------------------------------------------------------------------------
// Fragmen kalimat Deskripsi yang humanis.
//
// Satu fragmen per kategori, empat tingkat (0 = atas, 1, 2, 3 = bawah).
// Tingkat diambil dari skor tertinggi kriteria terpilih — rentang skor
// rubrik adalah 90+/78+/65+/sisanya — BUKAN dari nama kriteria, karena
// nama kriteria bisa diubah admin. Kunci memuat modul karena kode
// "kolaborasi" dipakai projek ("Kolaborasi (saat membuat)") dan senam
// ("Kolaborasi & Kerja Sama Tim") dengan makna berbeda. Kategori tak
// dikenal -> nama kriterianya apa adanya (fallback).
// ---------------------------------------------------------------------------
type TingkatFragmen = [string, string, string, string];
const FRAGMEN_DESKRIPSI: Record<string, TingkatFragmen> = {
  "projek:kreativitas": ["Sangat kreatif", "Kreatif", "Cukup kreatif", "Kurang kreatif"],
  "projek:penalaran_kritis": [
    "memiliki penalaran kritis yang tinggi",
    "memiliki penalaran kritis yang baik",
    "memiliki penalaran kritis yang cukup",
    "memiliki penalaran kritis yang kurang",
  ],
  "projek:kolaborasi": [
    "sangat kompak saat membuat",
    "kompak saat membuat",
    "cukup kompak saat membuat",
    "kurang kompak saat membuat",
  ],
  "projek:kualitas_produk": [
    "kualitas produk yang dihasilkan sangat baik",
    "kualitas produk yang dihasilkan baik",
    "kualitas produk yang dihasilkan cukup baik",
    "kualitas produk yang dihasilkan kurang baik",
  ],
  "senam:kekompakan": [
    "sangat kompak dan sinkron dalam bergerak",
    "kompak dan sinkron dalam bergerak",
    "cukup kompak dan sinkron dalam bergerak",
    "kurang kompak dan sinkron dalam bergerak",
  ],
  "senam:teknik": [
    "sangat menguasai teknik gerakan",
    "menguasai teknik gerakan",
    "cukup menguasai teknik gerakan",
    "kurang menguasai teknik gerakan",
  ],
  "senam:kreativitas_senam": [
    "sangat kreatif dalam variasi gerakan dan formasi",
    "kreatif dalam variasi gerakan dan formasi",
    "cukup kreatif dalam variasi gerakan dan formasi",
    "kurang kreatif dalam variasi gerakan dan formasi",
  ],
  "senam:kolaborasi": [
    "sangat kolaboratif dalam kerja sama tim",
    "kolaboratif dalam kerja sama tim",
    "cukup kolaboratif dalam kerja sama tim",
    "kurang kolaboratif dalam kerja sama tim",
  ],
};

function fragmenDeskripsi(modul: Modul, kodeKategori: string, skorMax: number, namaKriteria: string): string {
  const tingkat = skorMax >= 90 ? 0 : skorMax >= 78 ? 1 : skorMax >= 65 ? 2 : 3;
  return FRAGMEN_DESKRIPSI[`${modul}:${kodeKategori}`]?.[tingkat] ?? namaKriteria;
}

function gabungKalimat(fragmen: string[]): string {
  if (fragmen.length === 0) return "";
  if (fragmen.length === 1) return fragmen[0];
  const awal = fragmen[0].slice(0, 1).toUpperCase() + fragmen[0].slice(1);
  return [awal, ...fragmen.slice(1, -1)].join(", ") + ", dan " + fragmen[fragmen.length - 1];
}

function hitungHasilAsesmen(modul: Modul, kelasId: number) {
  const db = getDb();
  const t = MODUL[modul];
  const kelas = db.query("SELECT id, nama, tingkat FROM kelas WHERE id = ?").get(kelasId) as any;
  if (!kelas) return null;
  const kats = db.query(`SELECT id, kode, nama FROM ${t.kategori} ORDER BY urutan`).all() as {
    id: number;
    kode: string;
    nama: string;
  }[];

  const kelompok =
    modul === "projek"
      ? (db
          .query(
            `SELECT kel.id, kel.nama_kelompok, cp.nama AS cabang_nama, kel.nama_produk,
                    NULL AS judul_penampilan
             FROM kelompok kel LEFT JOIN cabang_produk cp ON cp.id = kel.cabang_id
             WHERE kel.kelas_id = ? ORDER BY kel.nama_kelompok`
          )
          .all(kelasId) as any[])
      : (db
          .query(
            `SELECT kel.id, kel.nama_kelompok, NULL AS cabang_nama, NULL AS nama_produk,
                    kel.judul_penampilan
             FROM senam_kelompok kel WHERE kel.kelas_id = ? ORDER BY kel.nama_kelompok`
          )
          .all(kelasId) as any[]);

  const hasil = kelompok.map((kel) => {
    const anggota = db
      .query(
        `SELECT COALESCE(m.nama, s.nama) AS nama, COALESCE(m.nis, '') AS nis
         FROM ${t.anggota} s LEFT JOIN murid m ON m.id = s.murid_id
         WHERE s.kelompok_id = ? ORDER BY s.urutan, s.id`
      )
      .all(kel.id) as { nama: string; nis: string }[];
    // Daftar foto kelompok ini (dipakai galeri di kartu versi Lengkap).
    // Rute sajinya berbeda per modul — /api/uploads (projek) vs
    // /api/senam/uploads (senam) — masing-masing membaca tabelnya sendiri,
    // jadi foto senam tidak bisa tertukar dengan foto projek.
    const foto = db
      .query(
        `SELECT f.id, f.filename, f.caption, f.uploaded_at,
                j.kode AS juri_kode, j.nama AS juri_nama
         FROM ${t.foto} f JOIN juri j ON j.id = f.juri_id
         WHERE f.kelompok_id = ? ORDER BY f.uploaded_at, f.id`
      )
      .all(kel.id) as {
      id: number;
      filename: string;
      caption: string;
      uploaded_at: string;
      juri_kode: string;
      juri_nama: string;
    }[];

    // Semua nilai kelompok ini, beserta identitas penilai & kriterianya.
    const rows = db
      .query(
        `SELECT p.juri_id, j.kode AS juri_kode, j.nama AS juri_nama,
                p.kategori_id, p.kriteria_id, kr.nama AS kriteria_nama, kr.skor_min,
                p.skor, p.updated_at
         FROM ${t.penilaian} p JOIN juri j ON j.id = p.juri_id
         JOIN ${t.kriteria} kr ON kr.id = p.kriteria_id
         WHERE p.kelompok_id = ? ORDER BY j.kode, p.kategori_id`
      )
      .all(kel.id) as any[];

    const penilaiMap = new Map<number, any>();
    for (const r of rows) {
      if (!penilaiMap.has(r.juri_id)) {
        penilaiMap.set(r.juri_id, {
          juri_id: r.juri_id,
          kode: r.juri_kode,
          nama: r.juri_nama,
          nilai: {} as Record<number, any>,
          terakhir_dinilai: r.updated_at,
        });
      }
      const p = penilaiMap.get(r.juri_id);
      p.nilai[r.kategori_id] = {
        kriteria_id: r.kriteria_id,
        kriteria_nama: r.kriteria_nama,
        skor: r.skor,
        skor_min: r.skor_min,
      };
      if (r.updated_at > p.terakhir_dinilai) p.terakhir_dinilai = r.updated_at;
    }
    const penilai = [...penilaiMap.values()].map((p) => {
      const jmlKategori = Object.keys(p.nilai).length;
      const lengkap = kats.length > 0 && jmlKategori === kats.length;
      const nilaiPenilai = lengkap
        ? bulat1(kats.reduce((a, k) => a + p.nilai[k.id].skor, 0) / kats.length)
        : null;
      return { ...p, jml_kategori: jmlKategori, lengkap, nilai_penilai: nilaiPenilai };
    });
    const lengkap = penilai.filter((p) => p.lengkap);
    const nilaiAkhir =
      lengkap.length > 0
        ? Math.round(lengkap.reduce((a, p) => a + p.nilai_penilai, 0) / lengkap.length)
        : null;

    // Rata-rata per kategori (dari penilai lengkap saja, satu himpunan
    // dengan Nilai Akhir supaya konsisten).
    const rataKategori: Record<number, number | null> = {};
    for (const k of kats) {
      rataKategori[k.id] =
        lengkap.length > 0
          ? bulat1(lengkap.reduce((a, p) => a + p.nilai[k.id].skor, 0) / lengkap.length)
          : null;
    }

    // Deskripsi: kriteria tertinggi per kategori dari penilai lengkap,
    // dirangkai menjadi satu kalimat humanis (lihat FRAGMEN_DESKRIPSI).
    let deskripsi = "Belum dinilai";
    if (lengkap.length > 0) {
      const fragmen: string[] = [];
      for (const k of kats) {
        const grup = new Map<number, { nama: string; skorMin: number; skorMax: number; jumlah: number }>();
        for (const p of lengkap) {
          const e = p.nilai[k.id];
          const g = grup.get(e.kriteria_id) || { nama: e.kriteria_nama, skorMin: e.skor_min, skorMax: -1, jumlah: 0 };
          if (e.skor > g.skorMax) g.skorMax = e.skor;
          g.jumlah += 1;
          grup.set(e.kriteria_id, g);
        }
        const terbaik = [...grup.values()].sort(
          (a, b) => b.skorMax - a.skorMax || b.jumlah - a.jumlah || b.skorMin - a.skorMin
        )[0];
        fragmen.push(
          terbaik ? fragmenDeskripsi(modul, k.kode, terbaik.skorMax, terbaik.nama) : "Belum dinilai"
        );
      }
      deskripsi = gabungKalimat(fragmen);
    }

    return {
      ...kel,
      anggota,
      jml_anggota: anggota.length,
      foto,
      jml_foto: foto.length,
      penilai,
      jml_penilai: penilai.length,
      jml_penilai_lengkap: lengkap.length,
      rata_kategori: rataKategori,
      nilai_akhir: nilaiAkhir,
      deskripsi,
      peringkat: null as number | null,
    };
  });

  // Urut peringkat: nilai tertinggi dulu, tanpa nilai di akhir, seri
  // nama kelompok; peringkat kompetisi (nilai sama = peringkat sama).
  hasil.sort((a, b) => {
    if (a.nilai_akhir == null && b.nilai_akhir == null) return a.nama_kelompok.localeCompare(b.nama_kelompok);
    if (a.nilai_akhir == null) return 1;
    if (b.nilai_akhir == null) return -1;
    if (b.nilai_akhir !== a.nilai_akhir) return b.nilai_akhir - a.nilai_akhir;
    return a.nama_kelompok.localeCompare(b.nama_kelompok);
  });
  let peringkat = 0;
  let lastNilai: number | null = null;
  hasil.forEach((h, i) => {
    if (h.nilai_akhir == null) {
      h.peringkat = null;
    } else {
      if (lastNilai == null || h.nilai_akhir !== lastNilai) peringkat = i + 1;
      h.peringkat = peringkat;
      lastNilai = h.nilai_akhir;
    }
  });

  return { modul, modul_label: t.label, kelas, kategori: kats, kelompok: hasil, dihitung_pada: new Date().toISOString() };
}

sec("get", "/hasil-asesmen", (c) => {
  const modul = c.req.query("modul") as Modul;
  if (modul !== "projek" && modul !== "senam") return bad(c, "modul harus projek atau senam");
  const kelasId = Number(c.req.query("kelas_id"));
  if (!kelasId) return bad(c, "kelas_id wajib");
  const h = hitungHasilAsesmen(modul, kelasId);
  if (!h) return bad(c, "Kelas tidak ditemukan", 404);
  return c.json(h);
});

// ---------------------------------------------------------------- ekspor CSV
const escCsv = (v: any) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

sec("get", "/hasil-asesmen/export.csv", (c) => {
  const modul = c.req.query("modul") as Modul;
  const versi = c.req.query("versi") || "ringkas";
  if (modul !== "projek" && modul !== "senam") return bad(c, "modul harus projek atau senam");
  if (versi !== "lengkap" && versi !== "ringkas") return bad(c, "versi harus lengkap atau ringkas");
  const kelasId = Number(c.req.query("kelas_id"));
  if (!kelasId) return bad(c, "kelas_id wajib");
  const h = hitungHasilAsesmen(modul, kelasId);
  if (!h) return bad(c, "Kelas tidak ditemukan", 404);

  let lines: string[] = [];
  if (versi === "ringkas") {
    // Persis 6 kolom yang ditetapkan: satu baris per murid.
    lines.push(["No", "Nama", "NIS", "Kelas", "Nilai Akhir", "Deskripsi"].map(escCsv).join(","));
    let no = 0;
    for (const kel of h.kelompok) {
      for (const a of kel.anggota) {
        no += 1;
        lines.push([no, a.nama, a.nis, h.kelas.nama, kel.nilai_akhir ?? "", kel.deskripsi].map(escCsv).join(","));
      }
    }
  } else {
    // Format panjang: satu baris per kelompok x penilai x kategori, jadi
    // mudah disaring di Excel; kelompok tanpa penilai tetap muncul.
    lines.push(
      [
        "Peringkat", "Kelas", "Kelompok",
        modul === "projek" ? "Cabang Produk" : "Judul Penampilan",
        modul === "projek" ? "Nama Produk" : "",
        "Anggota", "Penilai", "Kategori", "Kriteria", "Skor",
        "Nilai Penilai", "Nilai Akhir", "Deskripsi",
      ]
        .filter((x) => x !== "")
        .map(escCsv)
        .join(",")
    );
    const anggotaCell = (kel: any) =>
      kel.anggota.map((a: any) => `${a.nama}${a.nis ? ` (${a.nis})` : ""}`).join("; ");
    for (const kel of h.kelompok) {
      const dasar = [
        kel.peringkat ?? "",
        h.kelas.nama,
        kel.nama_kelompok,
        modul === "projek" ? kel.cabang_nama || "" : kel.judul_penampilan || "",
      ];
      if (modul === "projek") dasar.push(kel.nama_produk || "");
      dasar.push(anggotaCell(kel));
      if (!kel.penilai.length) {
        lines.push([...dasar, "", "", "", "", "", kel.nilai_akhir ?? "", kel.deskripsi].map(escCsv).join(","));
        continue;
      }
      for (const p of kel.penilai) {
        for (const k of h.kategori) {
          const e = p.nilai[k.id];
          lines.push(
            [
              ...dasar,
              `${p.kode} — ${p.nama}`,
              k.nama,
              e ? e.kriteria_nama : "",
              e ? e.skor : "",
              p.nilai_penilai ?? "",
              kel.nilai_akhir ?? "",
              kel.deskripsi,
            ]
              .map(escCsv)
              .join(",")
          );
        }
      }
    }
  }

  const csv = "\uFEFF" + lines.join("\r\n");
  logAktivitas(
    aktorAdmin(c),
    "admin",
    "Ekspor CSV hasil asesmen",
    `${MODUL[modul].label} • Kelas ${h.kelas.nama} • versi ${versi}`,
    clientIp(c)
  );
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="hasil-asesmen-${modul}-${h.kelas.nama}-${versi}.csv"`,
    },
  });
});

// ---------------------------------------------------------------- ekspor Excel per jenjang
// Satu berkas .xlsx per jenjang (Kelas 7 = Senam, Kelas 8–9 = Projek,
// mengikuti pemetaan modul di halaman Hasil), dua sheet — Ringkas (satu
// baris per murid, semua kelas di jenjang itu) dan Lengkap (satu baris
// per kelompok x penilai x kategori, kolom yang sama dengan CSV
// lengkap). Ringkas: baris diurutkan seperti Daftar Murid (GET
// /api/murid: tingkat, kelas, nama — tingkat sama untuk satu jenjang,
// jadi urut kelas lalu nama); Nilai Akhir angka murni tanpa *; kolom
// Kriteria di antara Nilai Akhir dan Deskripsi (Belum Berkembang 0–69,
// Berkembang 70–79, Cakap 80–89, Mahir 90–100, "Belum dinilai" bila
// belum ada penilai lengkap), bertanda * bila penilai lengkap < 4.
// Khusus admin (requireAuth), seperti semua endpoint menu ini.

// Tingkat capaian dari Nilai Akhir (dipakai kolom Kriteria di sheet
// Ringkas ekspor Excel). Batas ikut aturan Pak Gun 2026-12-02.
function kriteriaNilai(nilaiAkhir: number | null): string {
  if (nilaiAkhir == null) return "Belum dinilai";
  if (nilaiAkhir < 70) return "Belum Berkembang";
  if (nilaiAkhir < 80) return "Berkembang";
  if (nilaiAkhir < 90) return "Cakap";
  return "Mahir";
}
sec("get", "/hasil-asesmen/export-jenjang.xlsx", (c) => {
  const jenjang = c.req.query("jenjang");
  if (jenjang !== "7" && jenjang !== "8" && jenjang !== "9") return bad(c, "jenjang harus 7, 8, atau 9");
  const modul: Modul = jenjang === "7" ? "senam" : "projek";
  const db = getDb();
  const kelasList = db
    .query("SELECT id, nama, tingkat FROM kelas WHERE tingkat = ? ORDER BY nama")
    .all(jenjang) as { id: number; nama: string; tingkat: string }[];
  if (!kelasList.length) return bad(c, `Tidak ada kelas di jenjang ${jenjang}`, 404);
  const hasilList = kelasList.map((k) => ({ kelas: k, h: hitungHasilAsesmen(modul, k.id)! }));

  const ringkasHeader = ["No", "Nama", "NIS", "Kelas", "Nilai Akhir", "Kriteria", "Deskripsi"];
  // Kumpulkan tanpa No, urutkan seperti Daftar Murid, baru beri nomor.
  const ringkasData: {
    kelas: string;
    nama: string;
    nis: string;
    nilai: number | "";
    kriteria: string;
    deskripsi: string;
  }[] = [];
  let adaBintang = false;
  for (const { h } of hasilList) {
    for (const kel of h.kelompok) {
      const bintang = kel.nilai_akhir != null && kel.jml_penilai_lengkap < 4;
      if (bintang) adaBintang = true;
      for (const a of kel.anggota) {
        ringkasData.push({
          kelas: h.kelas.nama,
          nama: a.nama,
          nis: a.nis,
          nilai: kel.nilai_akhir ?? "",
          kriteria: kriteriaNilai(kel.nilai_akhir) + (bintang ? " *" : ""),
          deskripsi: kel.deskripsi,
        });
      }
    }
  }
  ringkasData.sort((x, y) =>
    x.kelas < y.kelas ? -1 : x.kelas > y.kelas ? 1 : x.nama < y.nama ? -1 : x.nama > y.nama ? 1 : 0
  );
  const ringkasRows: (string | number | null)[][] = ringkasData.map((r, i) => [
    i + 1,
    r.nama,
    r.nis,
    r.kelas,
    r.nilai,
    r.kriteria,
    r.deskripsi,
  ]);
  if (adaBintang) {
    ringkasRows.push([]);
    ringkasRows.push([
      "* Kriteria bertanda * = kelompok dinilai oleh kurang dari 4 penilai lengkap (4/4 kategori).",
    ]);
  }

  const lengkapHeader = [
    "Peringkat",
    "Kelas",
    "Kelompok",
    modul === "projek" ? "Cabang Produk" : "Judul Penampilan",
    ...(modul === "projek" ? ["Nama Produk"] : []),
    "Anggota",
    "Penilai",
    "Kategori",
    "Kriteria",
    "Skor",
    "Nilai Penilai",
    "Nilai Akhir",
    "Deskripsi",
  ];
  const anggotaCell = (kel: any) =>
    kel.anggota.map((a: any) => `${a.nama}${a.nis ? ` (${a.nis})` : ""}`).join("; ");
  const lengkapRows: (string | number | null)[][] = [];
  for (const { h } of hasilList) {
    for (const kel of h.kelompok) {
      const dasar: (string | number | null)[] = [
        kel.peringkat ?? "",
        h.kelas.nama,
        kel.nama_kelompok,
        modul === "projek" ? kel.cabang_nama || "" : kel.judul_penampilan || "",
      ];
      if (modul === "projek") dasar.push(kel.nama_produk || "");
      dasar.push(anggotaCell(kel));
      if (!kel.penilai.length) {
        lengkapRows.push([...dasar, "", "", "", "", "", kel.nilai_akhir ?? "", kel.deskripsi]);
        continue;
      }
      for (const p of kel.penilai) {
        for (const k of h.kategori) {
          const e = p.nilai[k.id];
          lengkapRows.push([
            ...dasar,
            `${p.kode} — ${p.nama}`,
            k.nama,
            e ? e.kriteria_nama : "",
            e ? e.skor : "",
            p.nilai_penilai ?? "",
            kel.nilai_akhir ?? "",
            kel.deskripsi,
          ]);
        }
      }
    }
  }

  const xlsx = buildXlsx([
    { name: "Ringkas", headers: ringkasHeader, rows: ringkasRows, widths: [6, 28, 16, 10, 12, 16, 70] },
    {
      name: "Lengkap",
      headers: lengkapHeader,
      rows: lengkapRows,
      widths:
        modul === "projek"
          ? [10, 10, 16, 18, 18, 42, 18, 20, 20, 8, 12, 12, 70]
          : [10, 10, 16, 22, 42, 18, 20, 20, 8, 12, 12, 70],
    },
  ]);
  logAktivitas(
    aktorAdmin(c),
    "admin",
    "Ekspor Excel hasil asesmen per jenjang",
    `Kelas ${jenjang} • ${kelasList.length} kelas`,
    clientIp(c)
  );
  return new Response(xlsx, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="hasil-asesmen-kelas-${jenjang}.xlsx"`,
    },
  });
});

export default hasilAsesmen;
