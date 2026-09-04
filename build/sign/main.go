// Command sign produces the Ed25519 signature that the KuGit self-updater
// verifies before applying a downloaded installer.
//
//	go run ./build/sign -key build/.release-signing-key -in path/to/installer.exe
//
// It prints the base64 (std) signature on stdout — build/publish.ps1
// captures that and writes it into releases.json as the asset's "sig".
// The private key file holds the base64 (std) 64-byte Ed25519 private key
// (see build/.release-signing-key, gitignored). The matching public key is
// compiled into the client as updater.ReleasePublicKeyB64.
//
// Verify manually with:
//
//	go run ./build/sign -verify -pub <b64pub> -sig <b64sig> -in installer.exe
package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"flag"
	"fmt"
	"os"
	"strings"
)

func main() {
	keyPath := flag.String("key", "", "path to the base64 Ed25519 private key file")
	inPath := flag.String("in", "", "path to the file to sign / verify")
	verify := flag.Bool("verify", false, "verify mode: check -sig against -pub")
	pubB64 := flag.String("pub", "", "verify mode: base64 Ed25519 public key")
	sigB64 := flag.String("sig", "", "verify mode: base64 Ed25519 signature")
	flag.Parse()

	if *inPath == "" {
		fail("missing -in")
	}
	data, err := os.ReadFile(*inPath)
	if err != nil {
		fail("read input: %v", err)
	}

	if *verify {
		pub, err := base64.StdEncoding.DecodeString(strings.TrimSpace(*pubB64))
		if err != nil || len(pub) != ed25519.PublicKeySize {
			fail("bad -pub")
		}
		sig, err := base64.StdEncoding.DecodeString(strings.TrimSpace(*sigB64))
		if err != nil || len(sig) != ed25519.SignatureSize {
			fail("bad -sig")
		}
		if !ed25519.Verify(pub, data, sig) {
			fail("signature INVALID")
		}
		fmt.Println("signature OK")
		return
	}

	if *keyPath == "" {
		fail("missing -key")
	}
	raw, err := os.ReadFile(*keyPath)
	if err != nil {
		fail("read key: %v", err)
	}
	priv, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil {
		fail("decode key: %v", err)
	}
	if len(priv) != ed25519.PrivateKeySize {
		fail("private key must be %d bytes, got %d", ed25519.PrivateKeySize, len(priv))
	}
	sig := ed25519.Sign(ed25519.PrivateKey(priv), data)
	fmt.Println(base64.StdEncoding.EncodeToString(sig))
}

func fail(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "sign: "+format+"\n", a...)
	os.Exit(1)
}
