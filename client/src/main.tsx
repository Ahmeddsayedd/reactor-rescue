import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { InviteControls } from './invite-controls.tsx';
import './styles.css';

function LandingPage() {
  return (
    <main className="landing">
      <section className="intro" aria-labelledby="title">
        <p className="tagline">Cooperative real-time multiplayer</p>
        <h1 id="title">
          Reactor <span>Rescue</span>
        </h1>
        <p className="description">
          Work with your crew to keep a failing reactor online.
        </p>
        <InviteControls page={new URL(window.location.href)} />
      </section>
      <div className="reactor" aria-hidden="true">
        <div className="reactor-ring">
          <div className="reactor-core" />
        </div>
      </div>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) {
  throw new Error('Missing React root element');
}

createRoot(root).render(
  <StrictMode>
    <LandingPage />
  </StrictMode>,
);
