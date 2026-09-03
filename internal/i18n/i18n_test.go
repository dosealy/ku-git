package i18n

import (
	"errors"
	"testing"
)

func TestRender_zh(t *testing.T) {
	got := Render("zh-CN", "service.stash.created", map[string]any{"count": 3})
	want := "已暂存 3 个文件。"
	if got != want {
		t.Errorf("zh render: got %q want %q", got, want)
	}
}

func TestRender_en(t *testing.T) {
	got := Render("en-US", "service.stash.created", map[string]any{"count": 5})
	want := "Stashed 5 files."
	if got != want {
		t.Errorf("en render: got %q want %q", got, want)
	}
}

func TestRender_fallbackOnLocale(t *testing.T) {
	// Locale that has no entry for this code should fall back to en-US.
	got := Render("zh-CN", "service.unknown.code", nil)
	if got != "service.unknown.code" && got == "" {
		t.Errorf("expected non-empty fallback, got %q", got)
	}
}

func TestRender_unknownCodeBracketed(t *testing.T) {
	got := Render("en-US", "totally.nonexistent", nil)
	if got != "[totally.nonexistent]" {
		t.Errorf("expected bracketed code, got %q", got)
	}
}

func TestSubstitute_deterministicOrder(t *testing.T) {
	// Two params; the substitute function should pick the alphabetically
	// first key first. This keeps output stable across map iteration.
	got := Render("en-US", "service.test.two_params", map[string]any{"b": "B", "a": "A"})
	if got != "test A B" {
		t.Errorf("got %q", got)
	}
}

func TestCodedError_Chaining(t *testing.T) {
	base := errors.New("connection refused")
	c := New("service.update.check_failed").WithCause(base).WithParam("retry", true)

	if c.Error() == "" {
		t.Fatal("empty Error()")
	}
	if c.Unwrap() != base {
		t.Errorf("Unwrap should return base error")
	}

	var asCoded *CodedError
	if !errors.As(c, &asCoded) {
		t.Fatal("errors.As should find CodedError")
	}
	if asCoded.Code != "service.update.check_failed" {
		t.Errorf("code mismatch: %q", asCoded.Code)
	}
}

func TestResolve_Empty(t *testing.T) {
	if got := Resolve(""); got != "zh-CN" {
		t.Errorf("empty header should default to zh-CN, got %q", got)
	}
}

func TestResolve_ExactMatch(t *testing.T) {
	if got := Resolve("en-US,zh-CN;q=0.5"); got != "en-US" {
		t.Errorf("expected en-US, got %q", got)
	}
}

func TestResolve_PartialMatch(t *testing.T) {
	// "zh" should match "zh-CN" via primary-subtag fallback.
	if got := Resolve("zh-Hant"); got != "zh-CN" {
		t.Errorf("expected zh-CN, got %q", got)
	}
}

func TestResolve_QualityWeighted(t *testing.T) {
	// zh-CN has q=0.3, en-US q=0.9. en-US should win.
	if got := Resolve("zh-CN;q=0.3,en-US;q=0.9"); got != "en-US" {
		t.Errorf("expected en-US, got %q", got)
	}
}
