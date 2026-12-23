import type { Core } from "@site/src/components/SpeedChart";

export const cores: Core[] = [
  {
    label: "JSPI",
    before: "@ffmpeg/core 0.13.0",
    note: "The default in browsers and Node.js versions that have JSPI.",
    rows: [
      { name: "1080p H.264 to 720p VP9", before: [24069, 26528, 32044], after: [8770, 10094, 13417] },
      { name: "1080p H.264, decode and resize only", before: [3339, 3353, 3456], after: [1446, 1456, 1490] },
      { name: "1080p HEVC, 10-bit, to 720p H.264", before: [5222, 6080, 8347], after: [2562, 3044, 4109] },
      { name: "1080p H.264 to 1080p H.264", before: [15822, 15914, 21360], after: [8256, 8313, 9603] },
      { name: "1080p H.264 to 720p H.264", before: [13849, 13953, 14063], after: [7683, 7758, 7938] },
      { name: "1080p H.264 to a 480 pixel GIF", before: [3416, 3459, 3633], after: [2861, 2881, 3014] },
      { name: "MP4 to MKV without encoding", before: [121, 124, 125], after: [108, 109, 115] },
      { name: "60 seconds of WAV to MP3", before: [856, 880, 889], after: [877, 882, 890] },
    ],
  },
  {
    label: "Single-thread",
    before: "@ffmpeg/core 0.13.0",
    note: "For browsers without JSPI. It needs no special page headers.",
    rows: [
      { name: "1080p H.264 to 720p VP9", before: [25357, 25776, 29119], after: [9907, 9927, 12832] },
      { name: "1080p H.264, decode and resize only", before: [3626, 3772, 4380], after: [1716, 1761, 2153] },
      { name: "1080p HEVC, 10-bit, to 720p H.264", before: [5672, 5880, 10529], after: [2865, 2910, 6178] },
      { name: "1080p H.264 to 1080p H.264", before: [17678, 18326, 27221], after: [9151, 9558, 13991] },
      { name: "1080p H.264 to 720p H.264", before: [14800, 14966, 15469], after: [8293, 8319, 8321] },
      { name: "1080p H.264 to a 480 pixel GIF", before: [3786, 4022, 4611], after: [3275, 3481, 3988] },
      { name: "MP4 to MKV without encoding", before: [177, 205, 280], after: [152, 165, 246] },
      { name: "60 seconds of WAV to MP3", before: [976, 1076, 1245], after: [979, 1091, 1228] },
    ],
  },
  {
    label: "Multithread",
    before: "@ffmpeg/core-mt 0.13.0",
    note: "Needs a cross-origin isolated page. 0.22.0 used about a third less memory. Times vary more between runs than on the other cores.",
    rows: [
      { name: "1080p H.264 to 720p VP9", before: [6578, 8821, 14802], after: [2925, 3061, 3762] },
      { name: "1080p H.264, decode and resize only", before: [1477, 1596, 1675], after: [549, 642, 680] },
      { name: "1080p HEVC, 10-bit, to 720p H.264", before: [2365, 3240, 4696], after: [948, 1034, 2482] },
      { name: "1080p H.264 to 1080p H.264", before: [4426, 5283, 12310], after: [2363, 2502, 5134] },
      { name: "1080p H.264 to 720p H.264", before: [3569, 3648, 8651], after: [1993, 2118, 5394] },
      { name: "1080p H.264 to a 480 pixel GIF", before: [2098, 2370, 2827], after: [1497, 1634, 1838] },
      { name: "MP4 to MKV without encoding", before: [232, 370, 1136], after: [161, 187, 331] },
      { name: "60 seconds of WAV to MP3", before: [1698, 1751, 1770], after: [735, 855, 889] },
    ],
  },
];
