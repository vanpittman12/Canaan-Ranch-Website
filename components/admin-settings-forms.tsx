"use client";

import { useActionState } from "react";
import {
  saveCapacityAction,
  saveDefaultRatesAction,
  saveEndowmentSettingsAction,
  saveNotificationEmailsAction,
  type SettingsActionState,
} from "@/app/actions/settings";
import type { AdminSettingsValues } from "@/lib/admin/settings-types";

const initial: SettingsActionState = {};

export function AdminSettingsForms({
  settings,
  endowment,
}: {
  settings: AdminSettingsValues;
  endowment?: { rate: string; overdueDays: number } | null;
}) {
  const [capacityState, capacityAction, capacityPending] = useActionState(saveCapacityAction, initial);
  const [rateState, rateAction, ratePending] = useActionState(saveDefaultRatesAction, initial);
  const [emailState, emailAction, emailPending] = useActionState(saveNotificationEmailsAction, initial);
  const [endowmentState, endowmentAction, endowmentPending] = useActionState(
    saveEndowmentSettingsAction,
    initial,
  );

  return (
    <div className="mt-8 space-y-6">
      <section className="surface-card">
        <h2 className="type-h2 text-forest">Total capacity</h2>
        <p className="mt-2 text-sm text-muted">
          This is the permitted tortoise total for the site. Going over it is a warning only. It
          never blocks intake, DocuSign, or deliveries.
        </p>
        <form action={capacityAction} className="mt-4 space-y-3">
          <label className="block" htmlFor="totalCapacity">
            <span className="type-label">Permitted tortoises</span>
            <input
              id="totalCapacity"
              className="field-control sm:max-w-40"
              type="number"
              name="totalCapacity"
              min={1}
              step={1}
              defaultValue={settings.totalCapacity}
              required
            />
          </label>
          {capacityState.error ? <p className="text-sm text-terracotta" role="alert">{capacityState.error}</p> : null}
          {capacityState.message ? <p className="text-sm text-forest" role="status">{capacityState.message}</p> : null}
          <button className="btn-secondary" type="submit" disabled={capacityPending}>
            {capacityPending ? "Saving…" : "Save capacity"}
          </button>
        </form>
      </section>

      <section className="surface-card">
        <h2 className="type-h2 text-forest">Default rates</h2>
        <p className="mt-2 text-sm text-muted">
          New intakes use these rates. Existing engagements keep the rates they already have.
        </p>
        <form action={rateAction} className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="block" htmlFor="adultRate">
            <span className="type-label">Adult rate (dollars)</span>
            <input
              id="adultRate"
              className="field-control"
              type="number"
              name="adultRate"
              min={1}
              step={1}
              defaultValue={settings.defaultAdultRate}
              required
            />
          </label>
          <label className="block" htmlFor="juvenileRate">
            <span className="type-label">Juvenile rate (dollars)</span>
            <input
              id="juvenileRate"
              className="field-control"
              type="number"
              name="juvenileRate"
              min={1}
              step={1}
              defaultValue={settings.defaultJuvenileRate}
              required
            />
          </label>
          <div className="sm:col-span-2">
            {rateState.error ? <p className="text-sm text-terracotta" role="alert">{rateState.error}</p> : null}
            {rateState.message ? <p className="text-sm text-forest" role="status">{rateState.message}</p> : null}
            <button className="btn-secondary mt-2" type="submit" disabled={ratePending}>
              {ratePending ? "Saving…" : "Save default rates"}
            </button>
          </div>
        </form>
      </section>

      <section className="surface-card">
        <h2 className="type-h2 text-forest">Notification emails</h2>
        <p className="mt-2 text-sm text-muted">
          These addresses get the new-engagement email. One address per line. The default is
          vpittman@beachparkcap.com.
        </p>
        <form action={emailAction} className="mt-4 space-y-3">
          <label className="block" htmlFor="emails">
            <span className="type-label">Email addresses</span>
            <textarea
              id="emails"
              className="field-control min-h-28"
              name="emails"
              defaultValue={settings.notificationEmails.join("\n")}
              required
            />
          </label>
          {emailState.error ? <p className="text-sm text-terracotta" role="alert">{emailState.error}</p> : null}
          {emailState.message ? <p className="text-sm text-forest" role="status">{emailState.message}</p> : null}
          <button className="btn-secondary" type="submit" disabled={emailPending}>
            {emailPending ? "Saving…" : "Save emails"}
          </button>
        </form>
      </section>

      {endowment ? (
        <section className="surface-card">
          <h2 className="type-h2 text-forest">Habitat endowment rate</h2>
          <p className="mt-2 text-sm text-muted">
            The default is $567.39 per tortoise received. A new rate applies to tortoises received on
            or after the day you save it. Earlier tortoises keep the rate that was in effect when they
            arrived. This money is Canaan Preserve’s own habitat trust. It is never added to a donor
            invoice.
          </p>
          <form action={endowmentAction} className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="block" htmlFor="endowmentRate">
              <span className="type-label">Rate per tortoise received (USD)</span>
              <input
                id="endowmentRate"
                className="field-control"
                name="rate"
                defaultValue={endowment.rate}
                required
              />
            </label>
            <label className="block" htmlFor="overdueDays">
              <span className="type-label">Alert if unpaid longer than (days)</span>
              <input
                id="overdueDays"
                className="field-control"
                name="overdueDays"
                type="number"
                min={1}
                defaultValue={endowment.overdueDays}
                required
              />
            </label>
            <div className="sm:col-span-2">
              {endowmentState.error ? (
                <p className="text-sm text-terracotta" role="alert">
                  {endowmentState.error}
                </p>
              ) : null}
              {endowmentState.message ? (
                <p className="text-sm text-forest" role="status">
                  {endowmentState.message}
                </p>
              ) : null}
              <button className="btn-secondary mt-2" type="submit" disabled={endowmentPending}>
                {endowmentPending ? "Saving…" : "Save endowment rate"}
              </button>
            </div>
          </form>
        </section>
      ) : null}
    </div>
  );
}
