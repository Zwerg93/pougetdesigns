import { Component, signal, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { RubyModeService } from '../../../core/services/ruby-mode.service';

interface NavLink {
  path: string;
  label: string;
  exact?: boolean;
}

@Component({
  selector: 'app-navbar',
  standalone: true,
  imports: [RouterLink, RouterLinkActive],
  templateUrl: './navbar.component.html',
  host: { '(document:keydown.escape)': 'closeMenu()' }
})
export class NavbarComponent {
  public rubyModeService = inject(RubyModeService);

  readonly links: NavLink[] = [
    { path: '/', label: 'Home', exact: true },
    { path: '/leistungen', label: 'Leistungen' },
    { path: '/portfolio', label: 'Portfolio' },
    { path: '/about', label: 'Über mich' },
    { path: '/spiel', label: 'Spiel' },
  ];

  // Signal for mobile menu responsive state
  isOpen = signal(false);

  toggleMenu() {
    this.isOpen.update(val => !val);
  }

  closeMenu() {
    this.isOpen.set(false);
  }
}
