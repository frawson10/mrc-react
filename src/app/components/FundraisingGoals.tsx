import { useEffect, useState } from "react";
import {
  fundraisingApi,
  giftMoney,
  type FundraisingGoal,
} from "../lib/fundraising-api";
import type { BlockProps } from "./Blocks";

export function GoalCards({ goals }: { goals: FundraisingGoal[] }) {
  return (
    <div className="fundraising-goal-grid">
      {goals.map((goal) => {
        const percentage = Math.min(
          100,
          Math.max(0, (goal.raisedCents / goal.targetCents) * 100),
        );
        return (
          <article className="fundraising-goal" key={goal.id}>
            <div className="fundraising-goal-heading">
              <h3>{goal.title}</h3>
              <span className="fundraising-status">
                {goal.status === "complete"
                  ? "Complete"
                  : goal.status === "closed"
                    ? "Closed"
                    : `${Math.floor(percentage)}% funded`}
              </span>
            </div>
            <p className="fundraising-amount">
              <strong>{giftMoney(goal.raisedCents)}</strong>
              <span> of {giftMoney(goal.targetCents)}</span>
            </p>
            <progress
              value={Math.min(goal.raisedCents, goal.targetCents)}
              max={goal.targetCents}
              aria-label={`${goal.title}: ${giftMoney(goal.raisedCents)} raised toward ${giftMoney(goal.targetCents)}`}
            />
          </article>
        );
      })}
    </div>
  );
}

export function FundraisingGoals(_props: BlockProps) {
  const [goals, setGoals] = useState<FundraisingGoal[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    void fundraisingApi
      .goals(controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setGoals(response.goals);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [retry]);
  return (
    <section className="section sm fundraising-section">
      <div className="wrap">
        <div className="section-head">
          <div>
            <div className="eyebrow">Your generosity at work</div>
            <h2>Our needs &amp; goals.</h2>
          </div>
        </div>
        <p className="fundraising-intro">
          Every gift helps sustain the monastery’s life of prayer and
          hospitality. These totals reflect gifts reviewed and allocated by our
          team.
        </p>
        {failed ? (
          <p className="fundraising-unavailable" role="status">
            Fundraising progress is temporarily unavailable.{" "}
            <button
              className="plain-button"
              onClick={() => setRetry((value) => value + 1)}
            >
              Try again
            </button>
          </p>
        ) : goals ? (
          <GoalCards goals={goals} />
        ) : (
          <p className="muted" role="status">
            Loading fundraising progress…
          </p>
        )}
      </div>
    </section>
  );
}
