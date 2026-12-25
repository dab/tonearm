use tonearm_core::plex::Plex;

/// Asks Plex for a sign-in code and checks that it is still waiting. Signs in to nothing.
#[tokio::test]
#[ignore = "needs the internet"]
async fn sign_in_can_be_started() {
    let plex = Plex::new("tonearm-automated-test".into()).unwrap();
    let pin = plex.new_pin().await.unwrap();
    assert!(!pin.code.is_empty());
    assert!(plex.sign_in_page(&pin).starts_with("https://app.plex.tv/auth#?clientID=tonearm-automated-test&code="));
    assert_eq!(plex.check_pin(&pin).await.unwrap(), None);
}
