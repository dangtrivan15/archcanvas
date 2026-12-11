import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AnimatedBanner } from '@/components/ui/animated-banner';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AnimatedBanner', () => {
  it('renders children when visible', () => {
    render(
      <AnimatedBanner visible variant="error">
        Something went wrong
      </AnimatedBanner>,
    );
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
  });

  it('does not render when not visible', () => {
    render(
      <AnimatedBanner visible={false} variant="error">
        Hidden content
      </AnimatedBanner>,
    );
    expect(screen.queryByText('Hidden content')).not.toBeInTheDocument();
  });

  it('uses role="alert" for error variant by default', () => {
    render(
      <AnimatedBanner visible variant="error">
        Error!
      </AnimatedBanner>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('uses role="status" for non-error variants by default', () => {
    render(
      <AnimatedBanner visible variant="warning">
        Warning!
      </AnimatedBanner>,
    );
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('uses role="status" for info variant', () => {
    render(
      <AnimatedBanner visible variant="info">
        Info!
      </AnimatedBanner>,
    );
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('applies error variant styling', () => {
    render(
      <AnimatedBanner visible variant="error">
        Error text
      </AnimatedBanner>,
    );
    const banner = screen.getByRole('alert');
    expect(banner.className).toContain('border-destructive/30');
    expect(banner.className).toContain('bg-destructive/10');
    expect(banner.className).toContain('text-foreground');
  });

  it('applies warning variant styling', () => {
    render(
      <AnimatedBanner visible variant="warning">
        Warning text
      </AnimatedBanner>,
    );
    const banner = screen.getByRole('status');
    expect(banner.className).toContain('border-warning-border');
    expect(banner.className).toContain('bg-warning');
    expect(banner.className).toContain('text-foreground');
  });

  it('applies success variant styling', () => {
    render(
      <AnimatedBanner visible variant="success">
        Success text
      </AnimatedBanner>,
    );
    const banner = screen.getByRole('status');
    expect(banner.className).toContain('border-success-border');
    expect(banner.className).toContain('bg-success');
    expect(banner.className).toContain('text-foreground');
  });

  it('allows role override', () => {
    render(
      <AnimatedBanner visible variant="error" role="log">
        Custom role
      </AnimatedBanner>,
    );
    expect(screen.getByRole('log')).toBeInTheDocument();
  });

  it('applies additional className', () => {
    render(
      <AnimatedBanner visible variant="info" className="custom-class">
        Styled
      </AnimatedBanner>,
    );
    const banner = screen.getByRole('status');
    expect(banner.className).toContain('custom-class');
  });
});
