# Afterlight

## Local training

Start the existing capture server from the repository root.

```sh
node training/server.mjs
```

Open `http://127.0.0.1:5500/index.html` in Live Server, or open `http://127.0.0.1:8000/` directly. The game saves recordings to `training/data/`. **Train model** runs `training/train.py` with your installed Python and PyTorch and saves the trained model to `neural-network/weights.json`. Local play and training work without a Supabase account.

## GitHub Pages

Publish the repository root with GitHub Pages. In the project's Supabase **Authentication → Sign In / Providers** settings, enable **Allow anonymous sign-ins**. The existing per-user storage policies also apply to anonymous sessions. [Supabase anonymous sign-ins](https://supabase.com/docs/guides/auth/auth-anonymous)

Visitors can open the site and play immediately. Starting a game in **Training** mode creates an anonymous session automatically. Finish a training game, select its game number and click **Train model**. Keep the page open until the progress bar reports **Saved trained weights**. Training runs in a browser worker on the visitor’s device.

The hosted game uses the two private buckets (`spatial-recordings` and `spatial-weights`) and tables (`spatial_recordings` and `spatial_model_versions`) in the configured Supabase project. Each visitor starts with the published model and can return to their own recordings and weights using the same browser profile. Clearing site data loses access to an anonymous session. To publish a new starting model from a local run, include the updated `neural-network/weights.json` in the Pages deployment.
