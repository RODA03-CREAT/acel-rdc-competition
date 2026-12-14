export const PRICE_PACKAGES = [
  { votes: 1, price: 500 },
  { votes: 10, price: 3000 },
  { votes: 25, price: 5000 },
  { votes: 150, price: 20000 },
  { votes: 500, price: 100000 },
] as const;

export type Stage = "semifinal" | "final";
export type Discipline = "eloquence" | "slam";

export function scoreSummary(votes: number, tickets: number) {
  const votePoints = Math.min((Math.max(0, votes) / 500) * 20, 20);
  const ticketPoints = Math.min((Math.max(0, tickets) / 40) * 30, 30);
  return {
    votePoints: round2(votePoints),
    ticketPoints: round2(ticketPoints),
    provisionalPoints: round2(votePoints + ticketPoints),
    voteProgress: Math.min((Math.max(0, votes) / 500) * 100, 100),
  };
}

export function formatFc(value: number) {
  return `${new Intl.NumberFormat("fr-FR").format(value)} FC`;
}

function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
