import { Component, signal } from '@angular/core';

const CONTACT_EMAIL = 'mapouget15160@gmail.com';

@Component({
  selector: 'app-kontakt',
  standalone: true,
  templateUrl: './kontakt.component.html'
})
export class KontaktComponent {
  /** Shown after the mail program was opened. */
  sent = signal(false);

  /** There is no mail backend: the form prepares a message in the visitor's mail program. */
  send(event: SubmitEvent) {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const email = String(data.get('email') ?? '').trim();
    const subject = String(data.get('subject') ?? '').trim() || `Anfrage von ${name}`;
    const message = String(data.get('message') ?? '').trim();
    const body = `${message}\n\n${name}\n${email}`;
    window.location.href =
      `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    this.sent.set(true);
  }
}
