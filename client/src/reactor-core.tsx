import type { ResourceCondition } from './reactor-condition.ts';

export function ReactorCore({ temperature, condition }: { temperature: number; condition: ResourceCondition }) {
  return <svg className="reactor-diagram" data-condition={condition} viewBox="0 0 128 128" aria-hidden="true">
    <path className="reactor-diagram-frame" d="M37 9H91L119 37V91L91 119H37L9 91V37Z" />
    <circle className="reactor-diagram-track" cx="64" cy="64" r="44" />
    <circle className="reactor-diagram-heat" cx="64" cy="64" r="44" pathLength="100"
      strokeDasharray={`${temperature} 100`} transform="rotate(-90 64 64)" />
    <circle className="reactor-diagram-rim" cx="64" cy="64" r="34" pathLength="96" strokeDasharray="2 6" />
    <path className="reactor-diagram-chamber" d="M64 32L92 48V80L64 96L36 80V48Z" />
    <path className="reactor-diagram-center" d="M64 45L80 54V74L64 83L48 74V54Z" />
  </svg>;
}
