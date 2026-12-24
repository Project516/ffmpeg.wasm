import type { Core } from "@site/src/components/SpeedChart";

export const browsers: Core[] = [
  {
    label: "Chrome",
    before: "@ffmpeg/core 0.13.0",
    note: "Chrome 159. Quality is lower than the original's at about the same file size. See the table below.",
    rows: [
      { name: "1080p H.264 to 720p H.264", before: [32642, 32651, 32688, 32726, 32842], after: [1538, 1556, 1565, 1610, 1621] },
      { name: "1080p H.264 to 1080p H.264", before: [63029, 63080, 63483], after: [2122, 2146, 2147, 2160, 2160] },
      { name: "1080p VP9 to 720p H.264", before: [34013, 34019, 34047, 34058, 34097], after: [1644, 1662, 1672, 1674, 1677] },
    ],
  },
  {
    label: "Firefox",
    before: "@ffmpeg/core 0.13.0",
    note: "Firefox 162. Quality is slightly lower than the original's at about the same file size. See the table below.",
    rows: [
      { name: "1080p H.264 to 720p H.264", before: [29049, 29050, 29057, 29114, 29201], after: [3292, 3322, 3337, 3341, 3630] },
      { name: "1080p H.264 to 1080p H.264", before: [56704, 56718, 56779, 56857, 56907], after: [5614, 5626, 5691, 5715, 5748] },
      { name: "1080p VP9 to 720p H.264", before: [30267, 30300, 30304, 30333, 30352], after: [3288, 3307, 3348, 3388, 3429] },
    ],
  },
];

export const cores: Core[] = [
  {
    label: "JSPI",
    before: "@ffmpeg/core 0.13.0",
    note: "The default in browsers and Node.js versions that have JSPI.",
    rows: [
      { name: "1080p H.264 to 720p VP9", before: [241578], after: [54953, 55243, 55313, 55456, 57324] },
      { name: "1080p H.264, decode and resize only", before: [4245, 4259, 4291, 4309, 4569], after: [1906, 1930, 1991, 2026, 2267] },
      { name: "1080p HEVC, 10-bit, to 720p H.264", before: [19695, 20185, 20251, 20460, 20915], after: [7627, 7808, 7846, 7930, 8069] },
      { name: "1080p H.264 to 1080p H.264", before: [39589, 40336, 40751, 40906, 41022], after: [14637, 14700, 14856, 14981, 15310] },
      { name: "1080p H.264 to 720p H.264", before: [20094, 20456, 20844, 21205, 21449], after: [7465, 7723, 7976, 8032, 8056] },
      { name: "1080p H.264 to a 480 pixel GIF", before: [3401, 3434, 3444, 3482, 3494], after: [2307, 2316, 2330, 2384, 2421] },
      { name: "MP4 to MKV without encoding", before: [156, 160, 160, 161, 176], after: [136, 136, 136, 143, 155] },
      { name: "60 seconds of WAV to MP3", before: [550, 554, 559, 560, 586], after: [553, 557, 567, 567, 596] },
    ],
  },
  {
    label: "Single-thread",
    before: "@ffmpeg/core 0.13.0",
    note: "For browsers without JSPI. It needs no special page headers.",
    rows: [
      { name: "1080p H.264 to 720p VP9", before: [248367], after: [60201, 60332, 60441, 60611, 60915] },
      { name: "1080p H.264, decode and resize only", before: [4577, 4579, 4586, 4606, 4676], after: [2185, 2225, 2256, 2291, 2484] },
      { name: "1080p HEVC, 10-bit, to 720p H.264", before: [21040, 21716, 21753, 21807, 21942], after: [8413, 8460, 8473, 8765, 8809] },
      { name: "1080p H.264 to 1080p H.264", before: [42381, 42836, 42958, 43349, 46942], after: [15737, 16043, 16134, 16324, 16592] },
      { name: "1080p H.264 to 720p H.264", before: [22005, 22072, 22620, 22676, 22861], after: [8136, 8471, 8621, 8823, 8832] },
      { name: "1080p H.264 to a 480 pixel GIF", before: [3682, 3717, 3725, 3727, 3778], after: [2544, 2559, 2601, 2665, 2695] },
      { name: "MP4 to MKV without encoding", before: [200, 206, 208, 209, 210], after: [158, 166, 167, 172, 184] },
      { name: "60 seconds of WAV to MP3", before: [609, 624, 627, 627, 690], after: [605, 606, 618, 629, 648] },
    ],
  },
  {
    label: "Multithread",
    before: "@ffmpeg/core-mt 0.13.0",
    note: "Needs a cross-origin isolated page. Loading the core is not included. It took under 0.2 seconds, against 1 to 1.5 for the original.",
    rows: [
      { name: "1080p H.264 to 720p VP9", before: [111850], after: [25530, 25530, 25584, 25763, 26897] },
      { name: "1080p H.264, decode and resize only", before: [2032, 2091, 2127, 2227, 2338], after: [1182, 1183, 1200, 1203, 1230] },
      { name: "1080p HEVC, 10-bit, to 720p H.264", before: [8647, 8884, 9038, 9295, 9318], after: [3583, 3602, 3660, 3784, 3807] },
      { name: "1080p H.264 to 1080p H.264", before: [17164, 17317, 17433, 17946, 18140], after: [6265, 6287, 6323, 6464, 6558] },
      { name: "1080p H.264 to 720p H.264", before: [8898, 9081, 9244, 9281, 9471], after: [3647, 3741, 3855, 3930, 3969] },
      { name: "1080p H.264 to a 480 pixel GIF", before: [1609, 1650, 1675, 1730, 1739], after: [1336, 1348, 1352, 1356, 1377] },
      { name: "MP4 to MKV without encoding", before: [204, 228, 258, 267, 543], after: [128, 131, 133, 134, 136] },
      { name: "60 seconds of WAV to MP3", before: [659, 663, 676, 677, 709], after: [700, 713, 732, 739, 785] },
    ],
  },
];
