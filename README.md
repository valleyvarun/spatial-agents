# Afterlight

## Local training

Start the existing capture server from the repository root.

```sh
node training/server.mjs
```

Open `http://127.0.0.1:5500/index.html` in Live Server, or open `http://127.0.0.1:8000/` directly. The game saves recordings to `training/data/`. **Train model** runs `training/train.py` with your installed Python and PyTorch and saves the trained model to `neural-network/weights.json`. Local play and training work without a Supabase account.

## GitHub Pages

Publish the repository root with GitHub Pages. In Supabase **Authentication → URL Configuration → Redirect URLs**, allow `https://valleyvarun.github.io/spatial-agents/` so email confirmations return visitors to the game. Use the actual site URL if you publish on a custom domain.

With email confirmation enabled, configure custom SMTP for public signups. Supabase's default email service sends confirmations only to project team addresses. [Supabase email delivery](https://supabase.com/docs/guides/auth/auth-smtp)

Visitors can use **Play as guest** for gameplay. To record or train, they sign in, finish a game in **Training** mode, select a game range and click **Train model**. Keep the page open until the progress bar reports **Saved trained weights**. Training runs in a browser worker on the visitor’s device.

The hosted game uses the two private buckets (`spatial-recordings` and `spatial-weights`) and tables (`spatial_recordings` and `spatial_model_versions`) in the configured Supabase project. Each account starts with the weights published in the repository and then uses its own saved versions. To publish a new starting model from a local run, include the updated `neural-network/weights.json` in the Pages deployment.
