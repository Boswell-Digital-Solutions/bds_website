const form = document.querySelector("[data-intake-form]");

if (form instanceof HTMLFormElement) {
  const statusElement = form.querySelector("[data-form-status]");
  const submitButton = form.querySelector("[data-submit-button]");
  const intakeUrl = form.dataset.intakeUrl?.trim() || "/api/intake/consultation";
  const fallbackEmail = form.dataset.fallbackEmail?.trim() ?? "";
  const timeoutMs = 8000;

  const setStatus = (state, message) => {
    if (!(statusElement instanceof HTMLElement)) {
      return;
    }

    statusElement.dataset.state = state;
    statusElement.textContent = message;
  };

  // The form still holds the visitor's words when a send fails. Offer them as a
  // ready-to-send email so nobody has to type the message twice.
  const offerEmail = (reason, payload) => {
    if (!fallbackEmail || !(statusElement instanceof HTMLElement)) {
      setStatus("error", `${reason} Email the business address on this page instead.`);
      return;
    }

    const subject = `Website request: ${payload.reason || "General"}`;
    const body = `${payload.message}\n\n${payload.name}\n${payload.email}`;
    const link = document.createElement("a");
    link.href = `mailto:${fallbackEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    link.textContent = "Open it as an email";
    link.style.textDecoration = "underline";

    setStatus("error", `${reason} Your message is still here. `);
    statusElement.append(link, `, already filled in, or write to ${fallbackEmail}.`);
  };

  const setSubmitting = (submitting) => {
    if (!(submitButton instanceof HTMLButtonElement)) {
      return;
    }

    submitButton.disabled = submitting;
    submitButton.textContent = submitting ? "Sending..." : "Send Request";
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (!form.reportValidity()) {
      return;
    }

    if (!intakeUrl) {
      setStatus(
        "error",
        `Online intake is not configured. Email ${fallbackEmail || "the business address on this page"} instead.`
      );
      return;
    }

    const formData = new FormData(form);
    const honeypot = formData.get("website");

    if (typeof honeypot === "string" && honeypot.trim() !== "") {
      form.reset();
      setStatus("success", "Request received.");
      return;
    }

    // Optional structured fields (for example on media.html) travel inside the
    // message text. The intake contract accepts only the fields below.
    const details = [];
    for (const field of form.querySelectorAll("[data-message-field]")) {
      const value = "value" in field ? String(field.value).trim() : "";
      if (value) {
        details.push(`${field.dataset.messageField}: ${value}`);
      }
    }
    const body = String(formData.get("message") || "").trim();

    const payload = {
      name: String(formData.get("name") || "").trim(),
      email: String(formData.get("email") || "").trim(),
      reason: String(formData.get("reason") || "").trim(),
      message: details.length > 0 ? `${details.join("\n")}\n\n${body}` : body,
      source_page: String(formData.get("source_page") || "contact.html").trim()
    };

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);

    setSubmitting(true);
    setStatus("pending", "Sending your message...");

    try {
      const response = await fetch(intakeUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey()
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      if (!response.ok) {
        throw new Error(`Intake responded ${response.status}`);
      }

      form.reset();
      setStatus("success", "Request received. BDS will review the submission and follow up by email.");
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "AbortError";
      offerEmail(
        timedOut
          ? "The online form took too long to respond, so your message may not have gone through."
          : "The online form could not send your message.",
        payload
      );
    } finally {
      clearTimeout(timer);
      setSubmitting(false);
    }
  });
}

function idempotencyKey() {
  if (globalThis.crypto?.randomUUID) {
    return `contact-${globalThis.crypto.randomUUID()}`;
  }
  return `contact-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
