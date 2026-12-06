import { useMutation } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { FeedbackList } from '../../components/feedback/FeedbackList';
import { Alert, ErrorAlert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Field } from '../../components/ui/Field';
import { api } from '../../lib/api';
import { useCompany } from '../company/company-context';

/** Anyone visiting a company's website can send feedback about it (no account needed). */
export function PublicFeedbackPage() {
  const { slug } = useParams();
  const [rating, setRating] = useState(0);
  const [message, setMessage] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [trap, setTrap] = useState('');
  const send = useMutation({
    mutationFn: () =>
      api('/public/feedback', {
        method: 'POST',
        body: {
          companySlug: slug,
          rating,
          message: message.trim(),
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(email.trim() ? { email: email.trim() } : {}),
          ...(trap ? { website: trap } : {}),
        },
      }),
  });
  const valid = rating > 0 && message.trim().length >= 5;
  return (
    <div className="w-full max-w-2xl space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Give us feedback</h1>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Tell us how we are doing. Your feedback goes to the company and to the NTS Transport team.
        </p>
      </div>
      {send.isSuccess ? (
        <Alert tone="success">Thank you. Your feedback has been sent.</Alert>
      ) : (
        <Card>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid && !send.isPending) send.mutate();
            }}
          >
            <fieldset>
              <legend className="mb-1 text-sm font-semibold">Your rating</legend>
              <div className="flex gap-1">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-label={`${n} star${n > 1 ? 's' : ''}`}
                    aria-pressed={rating === n}
                    onClick={() => setRating(n)}
                    className="grid size-11 place-items-center rounded-lg"
                  >
                    <Star
                      aria-hidden="true"
                      className={`size-7 ${n <= rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300 dark:text-slate-600'}`}
                    />
                  </button>
                ))}
              </div>
            </fieldset>
            <div>
              <label htmlFor="fb-msg" className="mb-1 block text-sm font-semibold">
                Your feedback
              </label>
              <textarea
                id="fb-msg"
                rows={5}
                maxLength={3000}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white p-3 text-sm dark:border-slate-600 dark:bg-slate-900"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Name (optional)"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Field
                label="Email (optional)"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
              <input
                tabIndex={-1}
                autoComplete="off"
                value={trap}
                onChange={(e) => setTrap(e.target.value)}
              />
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              By sending, you agree that we use your feedback, and your name and email if you give
              them, to improve and to reply.
            </p>
            {send.error && <ErrorAlert error={send.error} />}
            <Button type="submit" disabled={!valid} loading={send.isPending} loadingText="Sending…">
              Send feedback
            </Button>
          </form>
        </Card>
      )}
    </div>
  );
}

/** A company's administrators: feedback from the company's own website. */
export function CompanyFeedbackPage() {
  const { tenantId } = useCompany();
  return (
    <div className="w-full space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Customer feedback</h1>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          What visitors of your website have told you. The NTS Transport team sees it too.
        </p>
      </div>
      <FeedbackList
        listPath={`/tenants/${tenantId}/feedback`}
        handledPath={(id) => `/tenants/${tenantId}/feedback/${id}/handled`}
        queryKey={['company', tenantId, 'feedback']}
      />
    </div>
  );
}

/** Platform administrators: feedback from the platform website and from every company's website. */
export function PlatformFeedbackPage() {
  return (
    <div className="w-full space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Feedback</h1>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Feedback from the platform website and from the companies' own websites.
        </p>
      </div>
      <FeedbackList
        listPath="/platform/feedback"
        handledPath={(id) => `/platform/feedback/${id}/handled`}
        filterScope
        queryKey={['platform', 'feedback']}
      />
    </div>
  );
}
