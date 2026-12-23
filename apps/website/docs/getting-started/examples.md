import Grid from '@mui/material/Grid';
import MuiThemeProvider from "@site/src/components/common/MuiThemeProvider";
import ExampleCard from "@site/src/components/common/ExampleCard";

# Examples

Complete projects to copy. Each one converts a video with ffmpeg.wasm. Start
with the one for your framework. For the setup each framework needs, see
[bundlers and hosting](/docs/getting-started/setup).

<MuiThemeProvider>
  <Grid container rowSpacing={1} columnSpacing={1}>
    <Grid size={{ xs: 12, sm: 6, md: 6, lg: 6, xl: 4 }}>
      <ExampleCard
        img="/img/vanilla.png"
        title="Vanilla JavaScript"
        desc="Plain JavaScript"
        url="https://github.com/Project516/ffmpeg.wasm/tree/master/apps/vanilla-app"
      />
    </Grid>
    <Grid size={{ xs: 12, sm: 6, md: 6, lg: 6, xl: 4 }}>
      <ExampleCard
        img="/img/react-vite.png"
        title="React + Vite"
        desc="React with Vite"
        url="https://github.com/Project516/ffmpeg.wasm/tree/master/apps/react-vite-app"
      />
    </Grid>
    <Grid size={{ xs: 12, sm: 6, md: 6, lg: 6, xl: 4 }}>
      <ExampleCard
        img="/img/vue-vite.png"
        title="Vue + Vite"
        desc="Vue with Vite"
        url="https://github.com/Project516/ffmpeg.wasm/tree/master/apps/vue-vite-app"
      />
    </Grid>
    <Grid size={{ xs: 12, sm: 6, md: 6, lg: 6, xl: 4 }}>
      <ExampleCard
        img="/img/angular.png"
        title="Angular"
        desc="Angular"
        url="https://github.com/Project516/ffmpeg.wasm/tree/master/apps/angular-app"
      />
    </Grid>
    <Grid size={{ xs: 12, sm: 6, md: 6, lg: 6, xl: 4 }}>
      <ExampleCard
        img="/img/nextjs.png"
        title="Next.js"
        desc="Next.js"
        url="https://github.com/Project516/ffmpeg.wasm/tree/master/apps/nextjs-app"
      />
    </Grid>
    <Grid size={{ xs: 12, sm: 6, md: 6, lg: 6, xl: 4 }}>
      <ExampleCard
        img="/img/sveltekit-vite.png"
        title="SvelteKit + Vite"
        desc="SvelteKit with Vite"
        url="https://github.com/Project516/ffmpeg.wasm/tree/master/apps/sveltekit-app"
      />
    </Grid>
    <Grid size={{ xs: 12, sm: 6, md: 6, lg: 6, xl: 4 }}>
      <ExampleCard
        img="/img/solidstart-vite.png"
        title="SolidStart + Vite"
        desc="SolidStart with Vite"
        url="https://github.com/Project516/ffmpeg.wasm/tree/master/apps/solidstart-app"
      />
    </Grid>
  </Grid>
</MuiThemeProvider>
